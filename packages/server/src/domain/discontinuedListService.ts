import {
  getRepository,
  type DiscontinuedItemRecord,
  type DiscontinuedItemSource,
  type FileKind,
  type FileRecord,
  type ReconciliationRowRecord,
  type RunRecord,
  type UpsertDiscontinuedItemsResult,
} from "../db";
import { VENDOR_FILE_ADAPTERS, type VendorFileAdapter } from "../vendor/vendorFileRegistry";
import type { ParsedDiscontinuedList } from "../vendor/discontinuedListParser";
import { NotFoundError } from "../errors";
import { normalizeGtin, normalizeSku, interpretProductPhase, DISCONTINUED_LIST_PHASE } from "@cozywinters/shared";
import { parseMivaSnapshotCsv } from "../vendor/mivaCsv";
import { readStoredFileText, storedFileExists } from "../storage/fileStorage";

/**
 * The one vendor whose discontinued list we receive today (Olliix emails it). The list is stored per
 * vendor_key so another vendor could adopt it later, but the run pipeline treats exactly this vendor as
 * "list-driven" (see runPipeline.ts), so both places share this constant.
 */
export const DISCONTINUED_LIST_VENDOR_KEY = "olliix";

export interface DiscontinuedImportResult extends UpsertDiscontinuedItemsResult {
  /** Rows in the file that could not be used (blank/non-numeric UPC), for the upload message. */
  skipped: number;
  vendorKey: string;
}

/**
 * Merges a parsed notification into the cumulative list. Never deletes: an item stays discontinued until
 * someone brings it back (see bringBackDiscontinuedItem). A brought-back item returns to the list only if
 * this notification carries a newer discontinued date for it (Olliix discontinued it again).
 */
export async function importDiscontinuedList(
  parsed: ParsedDiscontinuedList,
  file: FileRecord,
  userId: string,
): Promise<DiscontinuedImportResult> {
  const repo = getRepository();
  const { added, updated, relisted } = await repo.upsertDiscontinuedItems(DISCONTINUED_LIST_VENDOR_KEY, parsed.items, file.id);
  await repo.insertAuditLog({
    actorId: userId,
    action: "DISCONTINUED_LIST_IMPORTED",
    entityType: "file",
    entityId: file.id,
    details: { vendorKey: DISCONTINUED_LIST_VENDOR_KEY, added, updated, relisted, skipped: parsed.skippedRows.length },
  });
  return { added, updated, relisted, skipped: parsed.skippedRows.length, vendorKey: DISCONTINUED_LIST_VENDOR_KEY };
}

export interface DiscontinuedItemView extends DiscontinuedItemRecord {
  /** Display name of whoever brought the item back, when known. */
  revivedByName: string | null;
}

/** Every item on the vendor's list, brought-back ones included, for the Discontinued List page. */
export async function listDiscontinuedItemsForPage(vendorKey: string = DISCONTINUED_LIST_VENDOR_KEY): Promise<DiscontinuedItemView[]> {
  const repo = getRepository();
  const items = await repo.listDiscontinuedItems(vendorKey);
  const names = new Map<string, string>();
  for (const id of new Set(items.map((i) => i.revivedBy).filter((id): id is string => id !== null))) {
    const user = await repo.findUserById(id);
    if (user) names.set(id, user.displayName || user.email);
  }
  return items.map((item) => ({ ...item, revivedByName: item.revivedBy ? (names.get(item.revivedBy) ?? null) : null }));
}

/** A Miva product matching a listed item's identifier, from the latest catalog snapshot. */
export interface DiscontinuedMivaMatch {
  productCode: string;
  productName: string;
  simpleInventory: string;
  dsInvMgt: string;
  active: string | null;
}

/** What the vendor's latest run had for an item: the vendor's quantity, and what the hub proposed. */
export interface DiscontinuedRunMatch {
  productCode: string | null;
  vendorQty: string | null;
  matchOutcome: string;
  reviewClass: string;
  currentStatus: string | null;
  proposedStatus: string | null;
  changed: boolean;
  decision: string;
}

export interface DiscontinuedPageItem {
  vendorKey: string;
  /** The vendor's match identifier (a UPC for Olliix, a SKU for Gobi). Named for history. */
  normalizedUpc: string;
  itemNo: string | null;
  description: string | null;
  division: string | null;
  category: string | null;
  discontinuedDate: string | null;
  /** "list" = from a discontinued-items file; "vendor_file" = the vendor's own inventory file flags it. */
  source: DiscontinuedItemSource;
  /** For vendor_file items still flagged: the status text the vendor's file used (e.g. "End of Life (EOL)"). */
  vendorPhase: string | null;
  revivedAt: string | null;
  revivedByName: string | null;
  miva: DiscontinuedMivaMatch[];
  lastRun: DiscontinuedRunMatch[];
}

export interface DiscontinuedVendorOption {
  vendorKey: string;
  vendorLabel: string;
  /** True for the vendor whose separate discontinued-items file we receive (Olliix). */
  hasList: boolean;
  discontinuedThreshold: number | null;
}

export interface DiscontinuedListPage {
  vendors: DiscontinuedVendorOption[];
  vendor: DiscontinuedVendorOption | null;
  items: DiscontinuedPageItem[];
  /** The catalog snapshot the Miva column came from; null when none is stored (or its file is gone). */
  mivaSnapshot: { fileId: string; filename: string; uploadedAt: string; site: string | null } | null;
  /** The run the "latest run" column came from; null before the vendor's first run. */
  latestRun: { id: string; runDate: string; createdAt: string } | null;
}

/** Vendors the page can show: active ones with a Discontinued threshold, plus any with stored items. */
export async function listDiscontinuedVendors(): Promise<DiscontinuedVendorOption[]> {
  const repo = getRepository();
  const result: DiscontinuedVendorOption[] = [];
  for (const c of await repo.listVendorConfigs()) {
    const stored = (await repo.listDiscontinuedItems(c.vendorKey)).length > 0;
    if (!(c.isActive && c.discontinuedThreshold !== null) && !stored) continue;
    result.push({
      vendorKey: c.vendorKey,
      vendorLabel: c.vendorLabel,
      hasList: c.vendorKey === DISCONTINUED_LIST_VENDOR_KEY,
      discontinuedThreshold: c.discontinuedThreshold,
    });
  }
  return result.sort((a, b) => a.vendorLabel.localeCompare(b.vendorLabel));
}

/** Every stored file id holding this vendor's inventory files (built-in file kinds and UI-configured vendors). */
async function vendorFileIds(vendorKey: string): Promise<Set<string>> {
  const repo = getRepository();
  const ids = new Set<string>();
  for (const [kind, adapter] of Object.entries(VENDOR_FILE_ADAPTERS) as [FileKind, VendorFileAdapter][]) {
    if (adapter.vendorKey !== vendorKey) continue;
    for (const f of await repo.listFiles(kind)) ids.add(f.id);
  }
  for (const f of await repo.listFiles("vendor_dynamic")) if (f.vendorKey === vendorKey) ids.add(f.id);
  return ids;
}

async function latestRunFor(vendorKey: string): Promise<RunRecord | null> {
  const ids = await vendorFileIds(vendorKey);
  return (
    (await getRepository().listRuns())
      .filter((r) => r.status === "ready" && ids.has(r.vendorFileId))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null
  );
}

/** A run row the vendor's OWN file marks discontinued (not the Olliix list overlay, not a brought-back override). */
function flaggedByVendorFile(row: ReconciliationRowRecord): boolean {
  const phase = (row.productPhase ?? "").trim();
  return phase !== "" && phase !== DISCONTINUED_LIST_PHASE && interpretProductPhase(phase) === "END_OF_LIFE_OR_DISCONTINUED";
}

/** Items the vendor's latest run flags from its own file, keyed by identifier. */
async function vendorFileFlagged(run: RunRecord | null): Promise<Map<string, ReconciliationRowRecord>> {
  const flagged = new Map<string, ReconciliationRowRecord>();
  if (!run) return flagged;
  for (const { row } of await getRepository().listRunRows(run.id)) {
    if (row.normalizedUpc && flaggedByVendorFile(row) && !flagged.has(row.normalizedUpc)) flagged.set(row.normalizedUpc, row);
  }
  return flagged;
}

/** Newest Miva snapshot usable for the active site: a manual upload (no site) or an API pull from that same site, like Home's picker. */
async function latestSnapshotFile() {
  const repo = getRepository();
  const site = await repo.getMivaActiveSite();
  const files = (await repo.listFiles("miva_snapshot"))
    .filter((f) => (f.sourceSite === null || f.sourceSite === site) && storedFileExists(f.storagePath))
    .sort((a, b) => (a.uploadedAt < b.uploadedAt ? 1 : -1));
  return files[0] ?? null;
}

/**
 * The Discontinued List page for one vendor: items from its discontinued-items file (Olliix)
 * and items its own inventory file flags as discontinued (Gobi, or a simple CSV vendor with
 * a status column), each cross-referenced with Miva (latest catalog snapshot, matched on the
 * vendor's own identifier) and with what the vendor's latest run saw and proposed.
 */
export async function getDiscontinuedListPage(requestedVendorKey?: string): Promise<DiscontinuedListPage> {
  const repo = getRepository();
  const vendors = await listDiscontinuedVendors();
  const vendor = vendors.find((v) => v.vendorKey === requestedVendorKey) ?? vendors.find((v) => v.hasList) ?? vendors[0] ?? null;
  if (!vendor) return { vendors, vendor: null, items: [], mivaSnapshot: null, latestRun: null };
  const config = await repo.findVendorConfigByKey(vendor.vendorKey);

  const latestRun = await latestRunFor(vendor.vendorKey);
  const flagged = await vendorFileFlagged(latestRun);

  // Stored rows: every list item, plus vendor-file items that are brought back or still flagged.
  const items = new Map<string, DiscontinuedPageItem>();
  for (const s of await listDiscontinuedItemsForPage(vendor.vendorKey)) {
    if (s.source === "vendor_file" && s.revivedAt === null && !flagged.has(s.normalizedUpc)) continue;
    items.set(s.normalizedUpc, {
      vendorKey: s.vendorKey,
      normalizedUpc: s.normalizedUpc,
      itemNo: s.itemNo,
      description: s.description,
      division: s.division,
      category: s.category,
      discontinuedDate: s.discontinuedDate,
      source: s.source,
      vendorPhase: flagged.get(s.normalizedUpc)?.productPhase ?? null,
      revivedAt: s.revivedAt,
      revivedByName: s.revivedByName,
      miva: [],
      lastRun: [],
    });
  }
  for (const [key, row] of flagged) {
    if (items.has(key)) continue;
    items.set(key, {
      vendorKey: vendor.vendorKey,
      normalizedUpc: key,
      itemNo: row.itemNo,
      description: row.description,
      division: null,
      category: null,
      discontinuedDate: null,
      source: "vendor_file",
      vendorPhase: row.productPhase ?? null,
      revivedAt: null,
      revivedByName: null,
      miva: [],
      lastRun: [],
    });
  }

  // Miva products keyed the way this vendor matches: GTIN for UPC vendors, MPN for SKU vendors, both for "Both".
  const strategy = config?.matchStrategy ?? "upc-to-gtin";
  const mivaByKey = new Map<string, DiscontinuedMivaMatch[]>();
  const snapshotFile = await latestSnapshotFile();
  if (snapshotFile) {
    for (const r of parseMivaSnapshotCsv(readStoredFileText(snapshotFile.storagePath)).rows) {
      const keys: string[] = [];
      if (strategy !== "sku-to-mpn") {
        const k = normalizeGtin(r.gtinRaw);
        if (k.valid && k.normalized !== null) keys.push(k.normalized);
      }
      if (strategy !== "upc-to-gtin") {
        const k = normalizeSku(r.mpnRaw);
        if (k.valid && k.normalized !== null) keys.push(k.normalized);
      }
      const match = { productCode: r.productCode, productName: r.productName, simpleInventory: r.currentSimpleInventory, dsInvMgt: r.currentDsInvMgt, active: r.active ?? null };
      for (const key of new Set(keys)) mivaByKey.set(key, [...(mivaByKey.get(key) ?? []), match]);
    }
  }

  const runByKey = new Map<string, DiscontinuedRunMatch[]>();
  if (latestRun) {
    for (const { row, decision } of await repo.listRunRows(latestRun.id)) {
      if (!row.normalizedUpc) continue;
      runByKey.set(row.normalizedUpc, [
        ...(runByKey.get(row.normalizedUpc) ?? []),
        {
          productCode: row.productCode,
          vendorQty: row.totalQtyRaw,
          matchOutcome: row.matchOutcome,
          reviewClass: row.reviewClass,
          currentStatus: row.current?.simpleInventory ?? null,
          // Blocked rows propose nothing; unchanged rows propose what Miva already has. The page labels both instead of showing a status.
          proposedStatus: row.proposed?.simpleInventory ?? null,
          changed: row.changed,
          decision: decision.status,
        },
      ]);
    }
  }

  return {
    vendors,
    vendor,
    items: [...items.values()].map((i) => ({ ...i, miva: mivaByKey.get(i.normalizedUpc) ?? [], lastRun: runByKey.get(i.normalizedUpc) ?? [] })),
    mivaSnapshot: snapshotFile
      ? { fileId: snapshotFile.id, filename: snapshotFile.originalFilename, uploadedAt: snapshotFile.uploadedAt, site: snapshotFile.sourceSite }
      : null,
    latestRun: latestRun ? { id: latestRun.id, runDate: latestRun.runDate, createdAt: latestRun.createdAt } : null,
  };
}

/**
 * "Bring back" (revive = true): the item stops counting as discontinued for runs, so a product someone
 * reactivated is not proposed No Longer Available again just because the vendor's stock is low or the
 * vendor's own file still calls it discontinued. revive = false undoes it. An item the vendor's own file
 * flags is stored here the first time it is brought back, since runs read brought-back items from here.
 */
export async function setDiscontinuedItemBroughtBack(
  normalizedUpc: string,
  revive: boolean,
  userId: string,
  vendorKey: string = DISCONTINUED_LIST_VENDOR_KEY,
): Promise<DiscontinuedItemRecord> {
  const repo = getRepository();
  let item = await repo.setDiscontinuedItemRevived(vendorKey, normalizedUpc, revive ? userId : null);
  if (!item && revive) {
    const row = (await vendorFileFlagged(await latestRunFor(vendorKey))).get(normalizedUpc);
    if (row) {
      await repo.upsertDiscontinuedItems(
        vendorKey,
        [{ normalizedUpc, itemNo: row.itemNo, description: row.description, division: null, category: null, discontinuedDate: null }],
        null,
        "vendor_file",
      );
      item = await repo.setDiscontinuedItemRevived(vendorKey, normalizedUpc, userId);
    }
  }
  if (!item) throw new NotFoundError("That item is not on this vendor's discontinued list.");
  await repo.insertAuditLog({
    actorId: userId,
    action: revive ? "DISCONTINUED_ITEM_BROUGHT_BACK" : "DISCONTINUED_ITEM_RELISTED",
    entityType: "discontinued_item",
    entityId: normalizedUpc,
    details: { vendorKey, source: item.source, itemNo: item.itemNo, description: item.description, discontinuedDate: item.discontinuedDate },
  });
  return item;
}
