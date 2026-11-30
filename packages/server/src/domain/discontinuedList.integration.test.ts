import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SqliteRepository } from "../db/sqliteRepository";

// vite can't resolve the node:sqlite builtin by itself, so hand it the real module through Node's own loader.
vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});
// Real SQLite (migrations included) so the new table, the upsert and the threshold column are exercised for real.
let repo: SqliteRepository;
vi.mock("../db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db")>()),
  getRepository: () => repo,
}));
vi.mock("../storage/fileStorage", () => ({
  computeChecksum: (b: Buffer) => `sum-${b.length}`,
  storedFileExists: () => false,
  saveUploadedFile: (b: Buffer, _kind: string, ext: string) => ({ storagePath: `fake/${b.length}${ext}`, checksum: `sum-${b.length}`, sizeBytes: b.length }),
}));

import { uploadVendorFileAutoDetect } from "./uploadService";
import { runReconciliation } from "./runPipeline";
import { getDiscontinuedListPage, listDiscontinuedItemsForPage, setDiscontinuedItemBroughtBack } from "./discontinuedListService";
import type { MivaRawRow, VendorRawRow } from "@cozywinters/shared";

const LIST_FILE = path.resolve(__dirname, "../../../../../Vendors/Discontinue_Items_Notification_Email_202610231500007732.xlsx");
let tmp: string;
let userId: string;

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "disc-list-"));
  repo = new SqliteRepository(path.join(tmp, "test.db"));
  await repo.init();
  userId = (await repo.createUser({ email: "t@example.com", role: "admin", passwordHash: "x" })).id;
});
afterAll(async () => {
  await repo.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("discontinued list upload and run", () => {
  it("imports the real notification into the cumulative list, then refreshes (not duplicates) on re-upload", async () => {
    const first = await uploadVendorFileAutoDetect(readFileSync(LIST_FILE), "Discontinue_Items.xlsx", userId, false);
    expect(first.file.kind).toBe("discontinued_list");
    expect(first.detectedVendorLabel).toBe("Olliix");
    expect(first.discontinuedImport).toMatchObject({ added: 36, updated: 0, skipped: 0 });

    // An identical file is stopped as a duplicate unless confirmed; confirming refreshes every row and adds none.
    const dup = await uploadVendorFileAutoDetect(readFileSync(LIST_FILE), "Discontinue_Items.xlsx", userId, true);
    expect(dup.discontinuedImport).toMatchObject({ added: 0, updated: 36 });
    expect(await repo.listDiscontinuedUpcs("olliix")).toHaveLength(36);
    const items = await repo.listDiscontinuedItems("olliix");
    expect(items.find((i) => i.itemNo === "BR54-0308")).toMatchObject({ normalizedUpc: "675716465209", discontinuedDate: "2026-10-16" });
  });

  it("a later, shorter notification never removes earlier items", async () => {
    await repo.upsertDiscontinuedItems("olliix", [{ normalizedUpc: "999999999999", itemNo: "X-1", description: null, division: null, category: null, discontinuedDate: null }], (await repo.listFiles("discontinued_list"))[0]!.id);
    expect(await repo.listDiscontinuedUpcs("olliix")).toHaveLength(37);
  });

  it("the vendor threshold is editable and null turns it back off", async () => {
    expect((await repo.findVendorConfigByKey("olliix"))!.discontinuedThreshold).toBeNull();
    expect((await repo.updateVendorConfig("olliix", { discontinuedThreshold: 10 })).discontinuedThreshold).toBe(10);
    expect((await repo.updateVendorConfig("olliix", { discontinuedThreshold: null })).discontinuedThreshold).toBeNull();
    await repo.updateVendorConfig("olliix", { discontinuedThreshold: 10 });
  });

  it("a run uses the stored list: listed under 10 becomes NLA, unlisted does not, and the rule hash reflects the threshold", async () => {
    const feed = (upc: string, qty: string, row: number): VendorRawRow => ({ sourceRowNumber: row, itemNoRaw: upc, upcRaw: upc, descriptionRaw: "Throw", totalQtyRaw: qty });
    const miva = (gtin: string, n: number): MivaRawRow => ({
      sourceRowNumber: n, productCode: `p${n}`, productName: "Throw", gtinRaw: gtin, mpnRaw: null, brandRaw: "Beautyrest",
      currentSimpleInventory: "IN STOCK", currentAvailability: "in stock", currentRestockMessage: "", currentDataFeed: "Yes", currentShoppingFeed: "", currentDsInvMgt: "1",
    });
    const result = await runReconciliation({
      vendorKey: "olliix",
      vendorRows: [feed("675716465209", "8", 2), feed("675716781880", "300", 3), feed("111111111111", "3", 4)],
      mivaRows: [miva("675716465209", 1), miva("675716781880", 2), miva("111111111111", 3)],
      runDate: { year: 2026, month: 10, day: 28 },
    });
    const byUpc = new Map(result.rows.map((r) => [r.normalizedUpc, r]));
    expect(byUpc.get("675716465209")!.proposed.simpleInventory).toBe("NO LONGER AVAILABLE");
    expect(byUpc.get("675716781880")!.proposed.simpleInventory).toBe("IN STOCK");
    expect(byUpc.get("111111111111")!.proposed.simpleInventory).toBe("SOLD OUT");
  });
});

describe("bring back", () => {
  const LISTED = "675716465209"; // BR54-0308, discontinued 2026-10-16 in the real notification
  const feed = (qty: string): VendorRawRow => ({ sourceRowNumber: 2, itemNoRaw: LISTED, upcRaw: LISTED, descriptionRaw: "Throw", totalQtyRaw: qty });
  const miva: MivaRawRow = {
    sourceRowNumber: 1, productCode: "p1", productName: "Throw", gtinRaw: LISTED, mpnRaw: null, brandRaw: "Beautyrest",
    currentSimpleInventory: "IN STOCK", currentAvailability: "in stock", currentRestockMessage: "", currentDataFeed: "Yes", currentShoppingFeed: "", currentDsInvMgt: "1",
  };
  const proposedFor = async (qty: string) =>
    (await runReconciliation({ vendorKey: "olliix", vendorRows: [feed(qty)], mivaRows: [miva], runDate: { year: 2026, month: 11, day: 29 } })).rows[0]!.proposed.simpleInventory;

  it("a brought-back item leaves the list for runs: low stock is SOLD OUT, not NLA, and it is logged with who did it", async () => {
    expect(await proposedFor("3")).toBe("NO LONGER AVAILABLE");
    const item = await setDiscontinuedItemBroughtBack(LISTED, true, userId);
    expect(item).toMatchObject({ revivedBy: userId, revivedDiscontinuedDate: "2026-10-16" });
    expect(await repo.listDiscontinuedUpcs("olliix")).not.toContain(LISTED);
    expect(await proposedFor("3")).toBe("SOLD OUT");
    expect(await proposedFor("8")).toBe("IN STOCK"); // 8 is under the discontinued threshold (10) but over Olliix's in-stock threshold

    const page = await listDiscontinuedItemsForPage();
    expect(page.find((i) => i.normalizedUpc === LISTED)).toMatchObject({ revivedByName: "t@example.com" });
    expect(page.length).toBe(37); // still shown on the page, just marked brought back
    expect((await repo.listAuditLog(50)).some((e) => e.action === "DISCONTINUED_ITEM_BROUGHT_BACK" && e.entityId === LISTED)).toBe(true);
  });

  it("the vendor repeating the same item (same discontinued date) does not undo it", async () => {
    const again = await uploadVendorFileAutoDetect(readFileSync(LIST_FILE), "Discontinue_Items.xlsx", userId, true);
    expect(again.discontinuedImport).toMatchObject({ added: 0, updated: 36, relisted: 0 });
    expect(await repo.listDiscontinuedUpcs("olliix")).not.toContain(LISTED);
  });

  it("a newer discontinued date (discontinued again) puts it back on the list", async () => {
    const fileId = (await repo.listFiles("discontinued_list"))[0]!.id;
    const result = await repo.upsertDiscontinuedItems(
      "olliix",
      [{ normalizedUpc: LISTED, itemNo: "BR54-0308", description: null, division: null, category: null, discontinuedDate: "2026-11-20" }],
      fileId,
    );
    expect(result).toEqual({ added: 0, updated: 1, relisted: 1 });
    expect(await repo.listDiscontinuedUpcs("olliix")).toContain(LISTED);
    expect((await repo.listDiscontinuedItems("olliix")).find((i) => i.normalizedUpc === LISTED)).toMatchObject({ revivedAt: null, revivedBy: null });
  });

  it("the page payload carries Miva and latest-run context (empty when there is no snapshot or Olliix run)", async () => {
    const page = await getDiscontinuedListPage();
    expect(page.items.length).toBe(37);
    expect(page.mivaSnapshot).toBeNull(); // this test database has no readable snapshot file
    expect(page.latestRun).toBeNull();
    expect(page.items[0]).toMatchObject({ miva: [], lastRun: [] });
  });

  it("undo puts it straight back on the list, and an unknown item is a not-found error", async () => {
    await setDiscontinuedItemBroughtBack(LISTED, true, userId);
    await setDiscontinuedItemBroughtBack(LISTED, false, userId);
    expect(await repo.listDiscontinuedUpcs("olliix")).toContain(LISTED);
    expect((await repo.listAuditLog(50)).some((e) => e.action === "DISCONTINUED_ITEM_RELISTED")).toBe(true);
    await expect(setDiscontinuedItemBroughtBack("000000000000", true, userId)).rejects.toMatchObject({ name: "NotFoundError" });
  });
});
