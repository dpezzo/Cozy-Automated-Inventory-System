import { getRepository, type DiscontinuedItemRecord, type FileRecord, type UpsertDiscontinuedItemsResult } from "../db";
import type { ParsedDiscontinuedList } from "../vendor/discontinuedListParser";
import { NotFoundError } from "../errors";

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
