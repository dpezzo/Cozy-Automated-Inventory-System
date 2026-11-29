import { getRepository } from "../db";
import { ValidationError, NotFoundError } from "../errors";
import { detectVendorFile } from "../vendor/vendorFileRegistry";
import { uploadVendorFileAutoDetect } from "./uploadService";

/**
 * Optional per-vendor "download link": a URL that serves the vendor's current
 * inventory file directly (K&H/PSUSA is the first), so staff can fetch it with
 * one click instead of downloading and re-uploading it by hand.
 *
 * The link usually carries its own access key (K&H's has `key=` in the query),
 * so it is treated like a password: stored in app_settings rather than on the
 * vendor record (which the non-admin vendor summaries are built from), only
 * ever returned by admin routes, and never written to the activity log, an
 * error message, or the server log. Only the host name is logged.
 */

const linkKey = (vendorKey: string) => `vendor_download_url:${vendorKey}`;
const MAX_URL_LENGTH = 2000;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;

export type Fetcher = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

async function requireVendor(vendorKey: string) {
  const config = await getRepository().findVendorConfigByKey(vendorKey);
  if (!config) throw new NotFoundError("Vendor not found.");
  return config;
}

export async function getVendorDownloadLink(vendorKey: string): Promise<string | null> {
  const raw = await getRepository().getAppSetting(linkKey(vendorKey));
  return raw && raw.trim() !== "" ? raw : null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "unknown";
  }
}

/** Every saved link, keyed by vendor -- admin only (Manage Vendors). */
export async function listVendorDownloadLinks(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const config of await getRepository().listVendorConfigs()) {
    const link = await getVendorDownloadLink(config.vendorKey);
    if (link) result[config.vendorKey] = link;
  }
  return result;
}

/** Active vendors that have a link: key and label only, safe for every signed-in user (feeds the Home page buttons). */
export async function listDownloadableVendors(): Promise<{ vendorKey: string; vendorLabel: string }[]> {
  const result: { vendorKey: string; vendorLabel: string }[] = [];
  for (const config of await getRepository().listVendorConfigs()) {
    if (!config.isActive) continue;
    if (await getVendorDownloadLink(config.vendorKey)) result.push({ vendorKey: config.vendorKey, vendorLabel: config.vendorLabel });
  }
  return result.sort((a, b) => a.vendorLabel.localeCompare(b.vendorLabel));
}

/** Saves (or, with null/blank, removes) a vendor's link. Only http/https links are accepted. */
export async function setVendorDownloadLink(vendorKey: string, url: unknown, userId: string): Promise<string | null> {
  await requireVendor(vendorKey);
  if (url !== null && url !== undefined && typeof url !== "string") {
    throw new ValidationError("INVALID_DOWNLOAD_LINK", "The download link must be text.");
  }
  const trimmed = (url ?? "").trim();
  const repo = getRepository();
  const previous = await getVendorDownloadLink(vendorKey);

  if (trimmed === "") {
    await repo.setAppSetting(linkKey(vendorKey), "");
    if (previous) {
      await repo.insertAuditLog({ actorId: userId, action: "VENDOR_DOWNLOAD_LINK_REMOVED", entityType: "vendor", entityId: vendorKey });
    }
    return null;
  }

  if (trimmed.length > MAX_URL_LENGTH) {
    throw new ValidationError("INVALID_DOWNLOAD_LINK", `The download link is too long (over ${MAX_URL_LENGTH} characters).`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError("INVALID_DOWNLOAD_LINK", "The download link is not a valid web address. It should start with https://");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ValidationError("INVALID_DOWNLOAD_LINK", "The download link must start with https:// (or http://).");
  }

  await repo.setAppSetting(linkKey(vendorKey), trimmed);
  if (trimmed !== previous) {
    await repo.insertAuditLog({
      actorId: userId,
      action: "VENDOR_DOWNLOAD_LINK_SET",
      entityType: "vendor",
      entityId: vendorKey,
      details: { host: parsed.host },
    });
  }
  return trimmed;
}

/** The filename from Content-Disposition (e.g. psusa_inventory.csv), with any path stripped; otherwise a generic one. */
function filenameFrom(response: Response, vendorKey: string, contentType: string): string {
  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const name = match?.[1] ? decodeURIComponent(match[1].trim()).split(/[\\/]/).pop() : undefined;
  if (name) return name;
  const ext = contentType.includes("spreadsheetml") ? ".xlsx" : ".csv";
  return `${vendorKey}-download${ext}`;
}

/** True when the body is an HTML page (an error or login page) rather than a data file. */
function looksLikeHtml(buffer: Buffer, contentType: string): boolean {
  if (contentType.includes("text/html")) return true;
  const start = buffer.subarray(0, 512).toString("utf8").replace(/^﻿/, "").trimStart().toLowerCase();
  return start.startsWith("<!doctype html") || start.startsWith("<html") || start.startsWith("<head") || start.startsWith("<body");
}

async function fetchFile(vendorKey: string, vendorLabel: string, url: string, fetcher: Fetcher): Promise<{ buffer: Buffer; filename: string }> {
  const fail = (reason: string): never => {
    throw new ValidationError("DOWNLOAD_FAILED", `Could not download the ${vendorLabel} file: ${reason}`);
  };

  let response: Response;
  try {
    response = await fetcher(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return fail(
      timedOut
        ? `the vendor's server did not respond within ${DOWNLOAD_TIMEOUT_MS / 1000} seconds. Try again later.`
        : "the vendor's server could not be reached. Check the link in Manage Vendors, or try again later.",
    );
  }
  if (!response.ok) {
    return fail(`the vendor's server answered with an error (HTTP ${response.status}). The link may have expired or changed; check it in Manage Vendors.`);
  }
  const declaredSize = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredSize) && declaredSize > MAX_DOWNLOAD_BYTES) {
    return fail("the file is larger than 25 MB, which is more than any inventory file should be.");
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (buffer.length === 0) return fail("the link returned an empty file.");
  if (buffer.length > MAX_DOWNLOAD_BYTES) return fail("the file is larger than 25 MB, which is more than any inventory file should be.");
  if (looksLikeHtml(buffer, contentType)) {
    return fail("the link returned a web page instead of a file (often a login or error page). The link may have expired or changed; check it in Manage Vendors.");
  }
  return { buffer, filename: filenameFrom(response, vendorKey, contentType) };
}

/**
 * Downloads a vendor's file from its saved link and stores it exactly like a
 * manual upload. The file must be detected as *this* vendor's file; anything
 * else is refused rather than stored under another vendor. An unchanged file
 * (same checksum as one already stored) is not stored again unless
 * confirmDuplicate is set; the existing copy is returned instead.
 */
export async function downloadVendorFile(vendorKey: string, userId: string, confirmDuplicate: boolean, fetcher: Fetcher = fetch) {
  const config = await requireVendor(vendorKey);
  if (!config.isActive) throw new ValidationError("VENDOR_INACTIVE", `${config.vendorLabel} is inactive.`);
  const url = await getVendorDownloadLink(vendorKey);
  if (!url) throw new ValidationError("NO_DOWNLOAD_LINK", `${config.vendorLabel} has no download link. An admin can add one in Manage Vendors.`);

  const repo = getRepository();
  try {
    const { buffer, filename } = await fetchFile(vendorKey, config.vendorLabel, url, fetcher);
    const detected = await detectVendorFile(buffer);
    if (detected.vendorKey !== vendorKey) {
      throw new ValidationError(
        "DOWNLOAD_VENDOR_MISMATCH",
        `The file from the ${config.vendorLabel} link looks like a different vendor's file, so it was not stored. Check the link in Manage Vendors.`,
      );
    }
    const result = await uploadVendorFileAutoDetect(buffer, filename, userId, confirmDuplicate);
    const unchanged = Boolean(result.duplicateOf) && !confirmDuplicate;
    await repo.insertAuditLog({
      actorId: userId,
      action: "VENDOR_FILE_DOWNLOADED",
      entityType: "file",
      entityId: result.file.id,
      details: { vendorKey, host: hostOf(url), rowCount: result.file.rowCount, unchanged },
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error.";
    await repo.insertAuditLog({
      actorId: userId,
      action: "VENDOR_FILE_DOWNLOAD_FAILED",
      entityType: "vendor",
      entityId: vendorKey,
      details: { host: hostOf(url), error: message },
    });
    throw err;
  }
}
