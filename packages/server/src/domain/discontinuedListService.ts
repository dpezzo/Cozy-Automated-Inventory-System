import { getRepository, type DiscontinuedItemRecord, type FileRecord, type UpsertDiscontinuedItemsResult } from "../db";
import type { ParsedDiscontinuedList } from "../vendor/discontinuedListParser";
import { NotFoundError } from "../errors";
import { normalizeGtin } from "@cozywinters/shared";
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

/** A Miva product whose GTIN matches a listed UPC, from the latest catalog snapshot. */
export interface DiscontinuedMivaMatch {
  productCode: string;
  productName: string;
  simpleInventory: string;
  dsInvMgt: string;
  active: string | null;
}

/** What the latest Olliix run had for a listed UPC: Olliix's quantity, and what the hub proposed. */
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

export interface DiscontinuedListPage {
  items: (DiscontinuedItemView & { miva: DiscontinuedMivaMatch[]; lastRun: DiscontinuedRunMatch[] })[];
  /** The catalog snapshot the Miva column came from; null when none is stored (or its file is gone). */
  mivaSnapshot: { fileId: string; filename: string; uploadedAt: string; site: string | null } | null;
  /** The run the "latest run" columns came from; null before the first Olliix run. */
  latestRun: { id: string; runDate: string; createdAt: string } | null;
}

/** Olliix's inventory workbook file kind (see vendorFileRegistry.ts). */
const OLLIIX_FILE_KIND = "olliix_workbook";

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
 * The Discontinued List page: every listed item, cross-referenced with what Miva shows
 * today (latest catalog snapshot, matched on GTIN the same way runs match Olliix) and
 * with what the latest Olliix run saw and proposed for it. Both are read-only context.
 */
export async function getDiscontinuedListPage(): Promise<DiscontinuedListPage> {
  const repo = getRepository();
  const items = await listDiscontinuedItemsForPage();

  const mivaByUpc = new Map<string, DiscontinuedMivaMatch[]>();
  const snapshotFile = await latestSnapshotFile();
  if (snapshotFile) {
    for (const r of parseMivaSnapshotCsv(readStoredFileText(snapshotFile.storagePath)).rows) {
      const key = normalizeGtin(r.gtinRaw);
      if (!key.valid || key.normalized === null) continue;
      const list = mivaByUpc.get(key.normalized) ?? [];
      list.push({
        productCode: r.productCode,
        productName: r.productName,
        simpleInventory: r.currentSimpleInventory,
        dsInvMgt: r.currentDsInvMgt,
        active: r.active ?? null,
      });
      mivaByUpc.set(key.normalized, list);
    }
  }

  const runByUpc = new Map<string, DiscontinuedRunMatch[]>();
  const olliixFileIds = new Set((await repo.listFiles(OLLIIX_FILE_KIND)).map((f) => f.id));
  const latestRun =
    (await repo.listRuns())
      .filter((r) => r.status === "ready" && olliixFileIds.has(r.vendorFileId))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null;
  if (latestRun) {
    for (const { row, decision } of await repo.listRunRows(latestRun.id)) {
      if (!row.normalizedUpc) continue;
      const list = runByUpc.get(row.normalizedUpc) ?? [];
      list.push({
        productCode: row.productCode,
        vendorQty: row.totalQtyRaw,
        matchOutcome: row.matchOutcome,
        reviewClass: row.reviewClass,
        currentStatus: row.current?.simpleInventory ?? null,
        // Blocked rows propose nothing; unchanged rows propose what Miva already has. The page labels both instead of showing a status.
        proposedStatus: row.proposed?.simpleInventory ?? null,
        changed: row.changed,
        decision: decision.status,
      });
      runByUpc.set(row.normalizedUpc, list);
    }
  }

  return {
    items: items.map((item) => ({ ...item, miva: mivaByUpc.get(item.normalizedUpc) ?? [], lastRun: runByUpc.get(item.normalizedUpc) ?? [] })),
    mivaSnapshot: snapshotFile
      ? { fileId: snapshotFile.id, filename: snapshotFile.originalFilename, uploadedAt: snapshotFile.uploadedAt, site: snapshotFile.sourceSite }
      : null,
    latestRun: latestRun ? { id: latestRun.id, runDate: latestRun.runDate, createdAt: latestRun.createdAt } : null,
  };
}

/**
 * "Bring back" (revive = true): the item stops counting as discontinued for runs, so a product someone
 * reactivated is not proposed No Longer Available again just because the vendor's stock is low.
 * revive = false undoes it and puts the item back on the list.
 */
export async function setDiscontinuedItemBroughtBack(
  normalizedUpc: string,
  revive: boolean,
  userId: string,
  vendorKey: string = DISCONTINUED_LIST_VENDOR_KEY,
): Promise<DiscontinuedItemRecord> {
  const repo = getRepository();
  const item = await repo.setDiscontinuedItemRevived(vendorKey, normalizedUpc, revive ? userId : null);
  if (!item) throw new NotFoundError("That item is not on the discontinued list.");
  await repo.insertAuditLog({
    actorId: userId,
    action: revive ? "DISCONTINUED_ITEM_BROUGHT_BACK" : "DISCONTINUED_ITEM_RELISTED",
    entityType: "discontinued_item",
    entityId: normalizedUpc,
    details: { vendorKey, itemNo: item.itemNo, description: item.description, discontinuedDate: item.discontinuedDate },
  });
  return item;
}
