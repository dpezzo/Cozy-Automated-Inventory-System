import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getRepository } from "../db";
import type { MivaActiveSite } from "../db";

/** Thrown for any Miva JSON API transport or application-level failure. Never carries the signing key or token. */
export class MivaApiError extends Error {
  constructor(
    message: string,
    public readonly errorCode?: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "MivaApiError";
  }
}

interface MivaApiConfig {
  storeUrl: string;
  storeCode: string;
  apiToken: string;
  signingKey: string;
  basicAuthUser?: string;
  basicAuthPassword?: string;
}

/** Env var suffix for the active site's credential set -- "" for development (today's unprefixed vars, kept as-is for backward compatibility), "_LIVE" for the live site once it's configured. */
function envSuffix(site: MivaActiveSite): "" | "_LIVE" {
  return site === "live" ? "_LIVE" : "";
}

interface SiteEnvVars {
  storeUrl: string | undefined;
  storeCode: string | undefined;
  apiToken: string | undefined;
  signingKey: string | undefined;
  basicAuthUser: string | undefined;
  basicAuthPassword: string | undefined;
}

/**
 * Credentials live once, in C:\Users\<you>\.miva\ (cozy.json / cozy-dev.json), shared by every project. When that file
 * exists it is used instead of the MIVA_* variables in .env. Skipped under test runs so the tests keep controlling the
 * environment. Returns undefined if the file is missing or unreadable, which falls back to the .env variables.
 */
function readCentralCredentials(site: MivaActiveSite): SiteEnvVars | undefined {
  if (process.env.NODE_ENV === "test") return undefined;
  try {
    const j = JSON.parse(readFileSync(join(homedir(), ".miva", site === "live" ? "cozy.json" : "cozy-dev.json"), "utf8"));
    return {
      storeUrl: j.endpoint,
      storeCode: j.store_code,
      apiToken: j.token,
      signingKey: j.signing_key,
      basicAuthUser: j.http_user,
      basicAuthPassword: j.http_password,
    };
  } catch {
    return undefined;
  }
}

function readSiteEnvVars(site: MivaActiveSite): SiteEnvVars {
  const central = readCentralCredentials(site);
  if (central) return central;
  const suffix = envSuffix(site);
  return {
    storeUrl: process.env[`MIVA_STORE_URL${suffix}`],
    storeCode: process.env[`MIVA_STORE_CODE${suffix}`],
    apiToken: process.env[`MIVA_API_TOKEN${suffix}`],
    signingKey: process.env[`MIVA_API_SIGNING_KEY${suffix}`],
    basicAuthUser: process.env[`MIVA_HTTP_BASIC_USER${suffix}`],
    basicAuthPassword: process.env[`MIVA_HTTP_BASIC_PASSWORD${suffix}`],
  };
}

async function loadConfig(): Promise<MivaApiConfig> {
  const site = await getRepository().getMivaActiveSite();
  const { storeUrl, storeCode, apiToken, signingKey, basicAuthUser, basicAuthPassword } = readSiteEnvVars(site);
  if (!storeUrl || !storeCode || !apiToken || !signingKey) {
    const suffix = envSuffix(site);
    throw new MivaApiError(
      `Miva API is not configured for the ${site} site. Set MIVA_STORE_URL${suffix}, MIVA_STORE_CODE${suffix}, MIVA_API_TOKEN${suffix}, and MIVA_API_SIGNING_KEY${suffix}.`,
    );
  }
  return {
    storeUrl: storeUrl.replace(/\/+$/, ""),
    storeCode,
    apiToken,
    signingKey,
    basicAuthUser,
    basicAuthPassword,
  };
}

/** Base64(HMAC-SHA256(base64-decoded signing key, raw JSON body)), per docs.miva.com JSON API auth guide. */
export function signRequestBody(rawBody: string, signingKeyBase64: string): string {
  const key = Buffer.from(signingKeyBase64, "base64");
  return createHmac("sha256", key).update(rawBody, "utf8").digest("base64");
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Redacts anything that could leak a credential from a logged request/response summary. */
function redactForLogging(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const clone: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  for (const key of Object.keys(clone)) {
    if (/token|signature|key|password|authorization/i.test(key)) clone[key] = "[REDACTED]";
  }
  return clone;
}

export interface MivaApiCallOptions {
  /** Overrides the default request timeout via the X-Miva-API-Timeout header (seconds). */
  timeoutSeconds?: number;
}

/**
 * Sends one JSON API request (a single Function call, an Iterations batch, or an
 * Operations multicall body) to the configured Miva store and returns the parsed
 * response. Retries transient failures with exponential backoff; never retries an
 * application-level Miva error (success: 0), since that reflects real request content.
 */
export async function callMivaApi(
  body: Record<string, unknown>,
  options: MivaApiCallOptions = {},
): Promise<Record<string, unknown> | unknown[]> {
  const config = await loadConfig();
  const fullBody = {
    Store_Code: config.storeCode,
    Miva_Request_Timestamp: String(Math.floor(Date.now() / 1000)),
    ...body,
  };
  const rawBody = JSON.stringify(fullBody);
  const signature = signRequestBody(rawBody, config.signingKey);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Miva-API-Authorization": `MIVA-HMAC-SHA256 ${config.apiToken}:${signature}`,
  };
  if (options.timeoutSeconds) headers["X-Miva-API-Timeout"] = String(options.timeoutSeconds);
  if (config.basicAuthUser && config.basicAuthPassword) {
    const basic = Buffer.from(`${config.basicAuthUser}:${config.basicAuthPassword}`).toString("base64");
    headers["Authorization"] = `Basic ${basic}`;
  }

  // MIVA_STORE_URL may be either the bare store domain (https://store.example.com) or
  // the full JSON API endpoint already ending in json.mvc (e.g. a store whose JSON API
  // is mounted at a non-default path, like https://dev.example.com/shopping/json.mvc).
  const url = /json\.mvc$/i.test(config.storeUrl) ? config.storeUrl : `${config.storeUrl}/mm5/json.mvc`;

  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(url, { method: "POST", headers, body: rawBody });
      if (RETRYABLE_STATUS.has(response.status) && attempt < MAX_ATTEMPTS) {
        await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1));
        continue;
      }
      const text = await response.text();
      let parsed: Record<string, unknown> | unknown[];
      try {
        parsed = JSON.parse(text);
      } catch {
        // eslint-disable-next-line no-console
        console.error(`Miva API non-JSON response body (HTTP ${response.status}):`, text.slice(0, 500));
        throw new MivaApiError(
          `Miva API returned a non-JSON response (HTTP ${response.status}).`,
          undefined,
          response.status,
        );
      }
      // Multicall (Iterations/Operations) responses are a bare JSON array, one
      // entry per iteration, each with its own success/error_code -- only a
      // single-Function response is a plain object with a top-level `success`.
      if (!Array.isArray(parsed) && parsed.success === 0) {
        throw new MivaApiError(
          typeof parsed.error_message === "string" ? parsed.error_message : "Miva API call failed.",
          typeof parsed.error_code === "string" ? parsed.error_code : undefined,
          response.status,
        );
      }
      return parsed;
    } catch (err) {
      lastError = err;
      if (err instanceof MivaApiError) throw err;
      if (attempt < MAX_ATTEMPTS) {
        await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1));
        continue;
      }
    }
  }
  // eslint-disable-next-line no-console
  console.error("Miva API request failed after retries:", redactForLogging(fullBody), lastError);
  throw new MivaApiError(
    lastError instanceof Error ? lastError.message : "Miva API request failed after retries.",
  );
}

/**
 * The store's own mount path (e.g. "/shopping" when MIVA_STORE_URL is
 * ".../shopping/json.mvc"), needed because product asset URLs (images) live
 * under this same mount on the storefront domain -- confirmed against the
 * development store: an active product's image only resolved at
 * "<storefront-origin>/shopping/graphics/...", not at the origin root, even
 * though the "link" custom field points to prettier "/shop/..." page URLs
 * that don't reflect this mount segment.
 */
export async function getMivaMountPath(): Promise<string> {
  const site = await getRepository().getMivaActiveSite();
  const storeUrl = readSiteEnvVars(site).storeUrl ?? "";
  try {
    return new URL(storeUrl).pathname.replace(/\/json\.mvc$/i, "").replace(/\/+$/, "");
  } catch {
    return "";
  }
}

/** True when the active site's required Miva API env vars are present, used to gate UI/route availability. */
export async function isMivaApiConfigured(): Promise<boolean> {
  const site = await getRepository().getMivaActiveSite();
  const { storeUrl, storeCode, apiToken, signingKey } = readSiteEnvVars(site);
  return Boolean(storeUrl && storeCode && apiToken && signingKey);
}
