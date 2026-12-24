import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { isIP } from "node:net";

/** Where a chat came from. Coarse on purpose: country, region and city only, never the IP address. */
export interface ChatLocation {
  country: string | null;
  region: string | null;
  city: string | null;
}

export type LocationLookup = (ip: string | undefined) => ChatLocation | null;

const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const RETRY_MS = 6 * 3600 * 1000;

/** True for addresses that have no place: loopback, private ranges, link-local. */
export function isPrivateIp(ip: string): boolean {
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a = 0, b = 0] = v4.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const l = ip.toLowerCase();
  return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80");
}

/** Pulls one file out of a .tar archive held in memory (enough for MaxMind's download; no other tar features needed). */
export function extractFromTar(tar: Buffer, wantedSuffix: string): Buffer | null {
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) return null;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const sizeText = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = parseInt(sizeText || "0", 8);
    if (Number.isNaN(size)) return null;
    const start = offset + 512;
    if (name.endsWith(wantedSuffix)) return tar.subarray(start, start + size);
    offset = start + Math.ceil(size / 512) * 512;
  }
  return null;
}

type Reader = { get(ip: string): unknown };

/**
 * Looks up country, region and city for an IP address with MaxMind's free GeoLite2-City file, read from this server's own
 * disk (nothing is sent out per lookup). Needs MAXMIND_ACCOUNT_ID and MAXMIND_LICENSE_KEY to download the file; without
 * them, or if anything fails, every lookup returns null and chat carries on exactly as before. The file is refreshed about weekly.
 */
export function createGeoLookup(env: NodeJS.ProcessEnv = process.env): { lookup: LocationLookup; stop(): void } {
  const accountId = env.MAXMIND_ACCOUNT_ID?.trim();
  const licenseKey = env.MAXMIND_LICENSE_KEY?.trim();
  const edition = (env.MAXMIND_EDITION?.trim() || "GeoLite2-City").replace(/[^A-Za-z0-9_-]/g, "");
  const dir = env.GEOIP_DIR?.trim() || path.join(os.tmpdir(), "chat-geoip");
  const file = path.join(dir, `${edition}.mmdb`);
  let reader: Reader | null = null;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  async function load(): Promise<boolean> {
    try {
      const { open } = await import("maxmind");
      reader = (await open(file)) as unknown as Reader;
      return true;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("Chat location file could not be read:", err instanceof Error ? err.message : err);
      return false;
    }
  }

  async function download(): Promise<void> {
    if (!accountId || !licenseKey) return;
    const url = `https://download.maxmind.com/geoip/databases/${edition}/download?suffix=tar.gz`;
    const auth = Buffer.from(`${accountId}:${licenseKey}`).toString("base64");
    const res = await fetch(url, { headers: { Authorization: `Basic ${auth}` }, redirect: "follow" });
    if (!res.ok) {
      const hint = res.status === 401 ? " (the account ID or license key was not accepted)" : res.status === 403 ? ` (this account may not include the ${edition} download; set MAXMIND_EDITION to the database the account has, such as GeoIP2-City)` : "";
      throw new Error(`MaxMind download answered ${res.status}${hint}`);
    }
    const mmdb = extractFromTar(gunzipSync(Buffer.from(await res.arrayBuffer())), ".mmdb");
    if (!mmdb || mmdb.length < 1_000_000) throw new Error("MaxMind download did not contain a usable city file");
    mkdirSync(dir, { recursive: true });
    const tmp = `${file}.part`;
    writeFileSync(tmp, mmdb);
    await rename(tmp, file);
  }

  function isFresh(): boolean {
    try {
      return Date.now() - statSync(file).mtimeMs < MAX_AGE_MS;
    } catch {
      return false;
    }
  }

  async function refresh(): Promise<void> {
    if (stopped) return;
    let delay = MAX_AGE_MS;
    try {
      if (!isFresh()) {
        await download();
        await load();
      } else if (!reader) {
        await load();
      }
    } catch (err) {
      delay = RETRY_MS; // try again later; chat is unaffected
      // eslint-disable-next-line no-console
      console.error("Chat location update failed (chats still work, just without location):", err instanceof Error ? err.message : err);
      if (!reader && existsSync(file)) await load(); // an older copy is still better than none
    }
    if (!stopped) {
      timer = setTimeout(() => void refresh(), delay);
      timer.unref();
    }
  }

  if (accountId && licenseKey) {
    void refresh();
  } else if (existsSync(file)) {
    void load();
  }

  const lookup: LocationLookup = (ip) => {
    if (!reader || !ip || isIP(ip.startsWith("::ffff:") ? ip.slice(7) : ip) === 0 || isPrivateIp(ip)) return null;
    try {
      const r = reader.get(ip.startsWith("::ffff:") ? ip.slice(7) : ip) as
        | { country?: { iso_code?: string }; subdivisions?: { iso_code?: string; names?: { en?: string } }[]; city?: { names?: { en?: string } } }
        | null;
      if (!r) return null;
      const out = {
        country: r.country?.iso_code ?? null,
        region: r.subdivisions?.[0]?.names?.en ?? r.subdivisions?.[0]?.iso_code ?? null,
        city: r.city?.names?.en ?? null,
      };
      return out.country || out.region || out.city ? out : null;
    } catch {
      return null;
    }
  };

  return { lookup, stop: () => { stopped = true; if (timer) clearTimeout(timer); } };
}

