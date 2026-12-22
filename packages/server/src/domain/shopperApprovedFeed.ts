import { randomBytes, timingSafeEqual } from "node:crypto";
import { stringify } from "csv-stringify/sync";
import type { MivaRawRow } from "@cozywinters/shared";
import { getRepository, type FileRecord } from "../db";
import { readStoredFileText, storedFileExists } from "../storage/fileStorage";
import { parseMivaSnapshotCsv } from "../vendor/mivaCsv";
import { easternNow } from "../autopilot/easternTime";
import { ensureAutopilotUser } from "../autopilot/processMessage";
import { pullMivaSnapshotFromApi } from "../miva/mivaProducts";

/**
 * Product feed for Shopper Approved (Darren, 2026-12-19). Shopper Approved reads a CSV from a
 * link once a week, so the hub serves one at a secret link, built from the newest LIVE Miva
 * catalog snapshot.
 *
 * Shopper Approved's rules (support, 2026-12-21, and its "Product Feeds explained" article):
 * list products at the child (variant) level with an item group (parent) ID, never reuse a
 * parent code as a child ID, and give every product a page URL and either a GTIN or a brand
 * plus an MPN. So the feed holds: every ACTIVE Normal product; every Variant whose parent is an
 * ACTIVE Parent (item_group_id = the parent code), except variants whose simple inventory says
 * NO LONGER AVAILABLE; and an ACTIVE Parent only when it has no such variants (so a parent code
 * is never both a row and a group ID). Miva variants are always inactive themselves (only
 * Parent and Normal products can be active), so a variant is judged by its parent.
 *
 * Columns: id (Miva product code), title, description (the category short description,
 * *CAT-SHORT_PRODUCT_DESCRIPTION / SHORTDESC, as plain text, per Cale 2026-12-22; falls back to the
 * *DF-PRODUCT_DESCRIPTION custom field when that is blank; a variant uses its parent's), brand, link (product page URL; a variant's
 * link opens its parent's page), image_link (thumbnail), mpn, item_group_id, gtin. A variant
 * with no brand of its own uses its parent's brand.
 */
/** Turns a Miva description into plain text: drops HTML tags, decodes common entities, collapses whitespace. */
export function plainText(value: string | undefined): string {
  return (value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

export const FEED_HEADERS = ["id", "title", "description", "brand", "link", "image_link", "mpn", "item_group_id", "gtin"] as const;

export interface FeedCounts {
  rows: number;
  normals: number;
  variants: number;
  /** Parents listed because they have no listable variants. */
  parents: number;
  missingImage: number;
  /** No product page URL in Miva (Shopper Approved requires one). */
  missingUrl: number;
  /** Neither a GTIN nor both a brand and an MPN (Shopper Approved requires one or the other). */
  missingIdentifier: number;
  /** No feed description in Miva (recommended, not required). */
  missingDescription: number;
}

export interface FeedBuild {
  csv: string;
  counts: FeedCounts;
}

const isActive = (v: string | undefined) => ["true", "1", "yes"].includes((v ?? "").trim().toLowerCase());

export function buildFeedFromRows(rows: MivaRawRow[]): FeedBuild {
  const kind = (r: MivaRawRow): "parent" | "variant" | "normal" => {
    const t = (r.productType ?? "").trim().toLowerCase();
    if (t === "parent") return "parent";
    if (t === "variant" || (t === "" && (r.parentCode ?? "").trim())) return "variant";
    return "normal";
  };

  const activeParents = new Map<string, MivaRawRow>();
  for (const r of rows) {
    if (r.productCode && kind(r) === "parent" && isActive(r.active) && !activeParents.has(r.productCode)) {
      activeParents.set(r.productCode, r);
    }
  }
  const listableVariant = (r: MivaRawRow) =>
    kind(r) === "variant" &&
    activeParents.has((r.parentCode ?? "").trim()) &&
    (r.currentSimpleInventory ?? "").trim().toUpperCase() !== "NO LONGER AVAILABLE";
  const parentsWithVariants = new Set<string>();
  for (const r of rows) if (r.productCode && listableVariant(r)) parentsWithVariants.add((r.parentCode ?? "").trim());

  const counts: FeedCounts = {
    rows: 0, normals: 0, variants: 0, parents: 0,
    missingImage: 0, missingUrl: 0, missingIdentifier: 0, missingDescription: 0,
  };
  const seen = new Set<string>();
  const records: string[][] = [];
  for (const r of rows) {
    if (!r.productCode || seen.has(r.productCode)) continue;
    const k = kind(r);
    if (k !== "variant" && !isActive(r.active)) continue;
    let parent: MivaRawRow | undefined;
    if (k === "variant") {
      if (!listableVariant(r)) continue;
      parent = activeParents.get((r.parentCode ?? "").trim());
    } else if (k === "parent" && parentsWithVariants.has(r.productCode)) {
      continue;
    }
    seen.add(r.productCode);
    const image = (r.thumbnailUrl ?? "").trim();
    const url = (r.productUrl ?? "").trim();
    const brand = (r.brandRaw ?? "").trim() || (parent?.brandRaw ?? "").trim();
    const mpn = (r.mpnRaw ?? "").trim();
    const gtin = (r.gtinRaw ?? "").trim();
    const description =
      plainText(r.shortDescription) ||
      plainText(parent?.shortDescription) ||
      plainText(r.feedDescription) ||
      plainText(parent?.feedDescription);
    if (!image) counts.missingImage++;
    if (!url) counts.missingUrl++;
    if (!gtin && !(brand && mpn)) counts.missingIdentifier++;
    if (!description) counts.missingDescription++;
    counts.rows++;
    if (k === "variant") counts.variants++;
    else if (k === "parent") counts.parents++;
    else counts.normals++;
    records.push([r.productCode, r.productName.trim(), description, brand, url, image, mpn, parent ? parent.productCode : "", gtin]);
  }
  return { csv: stringify([[...FEED_HEADERS], ...records]), counts };
}

// ---------- Settings, token, status ----------

const KEY = {
  token: "shopper_approved_feed_token",
  lastFetch: "shopper_approved_feed_last_fetch",
  lastRefresh: "shopper_approved_feed_last_refresh",
  lastRefreshDay: "shopper_approved_feed_last_refresh_day",
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;
/** A live snapshot older than this is replaced by the nightly refresh. */
const REFRESH_AFTER_MS = 20 * 60 * 60 * 1000;
/** Eastern time the nightly refresh starts, ahead of Shopper Approved's weekly read. */
const REFRESH_TIME = "04:30";

export async function getFeedToken(): Promise<string | null> {
  const t = await getRepository().getAppSetting(KEY.token);
  return t && t.length >= 32 ? t : null;
}

export async function enableFeed(regenerate: boolean): Promise<string> {
  const existing = await getFeedToken();
  if (existing && !regenerate) return existing;
  const token = randomBytes(24).toString("hex");
  await getRepository().setAppSetting(KEY.token, token);
  return token;
}

export async function disableFeed(): Promise<void> {
  await getRepository().setAppSetting(KEY.token, "");
}

export function tokenMatches(given: string, stored: string | null): boolean {
  if (!stored) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(stored);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class FeedUnavailableError extends Error {}

/** The newest readable snapshot pulled from the LIVE Miva store (never a dev pull or a manual upload). */
export async function newestLiveSnapshot(now: Date = new Date()): Promise<FileRecord | null> {
  const since = new Date(now.getTime() - 14 * DAY_MS).toISOString();
  const files = await getRepository().listFiles("miva_snapshot", since);
  return files.find((f) => f.sourceSite === "live" && storedFileExists(f.storagePath)) ?? null;
}

export async function renderFeed(): Promise<FeedBuild & { snapshot: FileRecord }> {
  const snapshot = await newestLiveSnapshot();
  if (!snapshot) throw new FeedUnavailableError("No recent catalog pull from the live Miva store is available.");
  const { rows } = parseMivaSnapshotCsv(readStoredFileText(snapshot.storagePath));
  return { ...buildFeedFromRows(rows), snapshot };
}

export async function recordFetch(now: Date = new Date()): Promise<void> {
  await getRepository().setAppSetting(KEY.lastFetch, now.toISOString());
}

export interface FeedStatus {
  enabled: boolean;
  /** Path (not the full URL) of the secret link, so the page can prefix its own address. Null when off. */
  path: string | null;
  lastFetchedAt: string | null;
  lastRefresh: { at: string; pulled: boolean; error: string | null } | null;
  snapshot: { uploadedAt: string } | null;
  counts: FeedCounts | null;
  problem: string | null;
}

export async function getFeedStatus(): Promise<FeedStatus> {
  const repo = getRepository();
  const token = await getFeedToken();
  let counts: FeedCounts | null = null;
  let snapshot: FeedStatus["snapshot"] = null;
  let problem: string | null = null;
  try {
    const built = await renderFeed();
    counts = built.counts;
    snapshot = { uploadedAt: built.snapshot.uploadedAt };
  } catch (err) {
    problem = err instanceof FeedUnavailableError ? err.message : "The catalog could not be read.";
  }
  const rawRefresh = await repo.getAppSetting(KEY.lastRefresh);
  let lastRefresh: FeedStatus["lastRefresh"] = null;
  if (rawRefresh) {
    try {
      lastRefresh = JSON.parse(rawRefresh);
    } catch {
      lastRefresh = null;
    }
  }
  return {
    enabled: token !== null,
    path: token ? `/feeds/shopperapproved/${token}.csv` : null,
    lastFetchedAt: (await repo.getAppSetting(KEY.lastFetch)) || null,
    lastRefresh,
    snapshot,
    counts,
    problem,
  };
}

// ---------- Nightly refresh ----------

let running = false;

/**
 * Once per Eastern day, at the first check at or after 04:30: if the feed is on and the
 * Miva store the hub is pointed at is live, and the newest live snapshot is over 20 hours
 * old, pull a fresh one. (Autopilot pulls count too, so on a busy day this does nothing.)
 * The day is marked first so a failure never loops. Returns true when it ran.
 */
export async function runFeedRefreshIfDue(now: Date = new Date()): Promise<boolean> {
  if (running) return false;
  running = true;
  try {
    if (!(await getFeedToken())) return false;
    const { day, time } = easternNow(now);
    if (time < REFRESH_TIME) return false;
    const repo = getRepository();
    if ((await repo.getAppSetting(KEY.lastRefreshDay)) === day) return false;
    await repo.setAppSetting(KEY.lastRefreshDay, day);

    let result: { at: string; pulled: boolean; error: string | null } = { at: now.toISOString(), pulled: false, error: null };
    try {
      if ((await repo.getMivaActiveSite()) !== "live") {
        result.error = "The hub is pointed at the development Miva store, so no live catalog was pulled.";
      } else {
        const newest = await newestLiveSnapshot(now);
        if (!newest || now.getTime() - new Date(newest.uploadedAt).getTime() > REFRESH_AFTER_MS) {
          const user = await ensureAutopilotUser();
          await pullMivaSnapshotFromApi(user.id);
          result.pulled = true;
        }
      }
    } catch (err) {
      result.error = err instanceof Error ? err.message : "Unknown error.";
      console.error("Shopper Approved feed refresh failed:", result.error);
    }
    await repo.setAppSetting(KEY.lastRefresh, JSON.stringify(result));
    return true;
  } catch (err) {
    console.error("Shopper Approved feed refresh check failed:", err instanceof Error ? err.message : err);
    return false;
  } finally {
    running = false;
  }
}

const TICK_MS = 10 * 60 * 1000;

export function startFeedRefreshScheduler(): { stop: () => void } {
  const timer = setInterval(() => void runFeedRefreshIfDue(), TICK_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
