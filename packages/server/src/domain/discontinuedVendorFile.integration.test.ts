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
// Real SQLite and real file storage in a temp dir: a UI-configured vendor with a status column, end to end.
let repo: SqliteRepository;
vi.mock("../db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db")>()),
  getRepository: () => repo,
}));

import { uploadFile, uploadVendorFileAutoDetect } from "./uploadService";
import { createRun } from "./runService";
import { createVendorConfig } from "./vendorConfigService";
import { getDiscontinuedListPage, setDiscontinuedItemBroughtBack } from "./discontinuedListService";
import { BROUGHT_BACK_PHASE } from "@cozywinters/shared";

const MIVA = readFileSync(path.resolve(__dirname, "../../test-fixtures/synthetic/Miva_synthetic_pre_import.csv"));
const VENDOR = "status-co";
// P002 and P003 in the Miva fixture are Serta, managed (1), IN STOCK, GTIN 000000000002 / 000000000003.
const FILE = Buffer.from(["Barcode,On Hand,Lifecycle", "000000000002,3,Discontinued", "000000000003,50,Active"].join("\n"));

let tmp: string;
let userId: string;
let mivaFileId: string;

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "disc-vendor-file-"));
  process.env.UPLOAD_DIR = path.join(tmp, "files");
  repo = new SqliteRepository(path.join(tmp, "test.db"));
  await repo.init();
  userId = (await repo.createUser({ email: "t@example.com", role: "admin", passwordHash: "x" })).id;
  mivaFileId = (await uploadFile(MIVA, "miva.csv", "miva_snapshot", userId, true)).file.id;
  await createVendorConfig(
    {
      vendorKey: VENDOR,
      vendorLabel: "Status Co",
      inStockThreshold: 6,
      timezone: "America/New_York",
      brandAllowlist: ["Serta"],
      matchStrategy: "upc-to-gtin",
      fileShape: "simple_csv",
      columnMapping: { identifierColumn: "Barcode", identifierType: "upc", quantityColumn: "On Hand", statusColumn: "Lifecycle" },
    },
    userId,
  );
  await repo.updateVendorConfig(VENDOR, { discontinuedThreshold: 10 });
});
afterAll(async () => {
  await repo.close();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.UPLOAD_DIR;
});

async function runOnce(confirmDuplicate: boolean) {
  const vendorFile = await uploadVendorFileAutoDetect(FILE, "status.csv", userId, true);
  const run = await createRun({ vendorFileId: vendorFile.file.id, mivaFileId, runDate: { year: 2026, month: 11, day: 29 }, createdBy: userId, confirmDuplicate });
  return new Map((await repo.listRunRows(run.id)).map(({ row }) => [row.productCode, row]));
}

describe("discontinued signal from a vendor's own status column", () => {
  it("the status column drives NLA, and the item appears on that vendor's Discontinued List with Miva and run context", async () => {
    const rows = await runOnce(false);
    expect(rows.get("P002")!.proposed.simpleInventory).toBe("NO LONGER AVAILABLE");
    expect(rows.get("P002")!.productPhase).toBe("Discontinued");
    expect(rows.get("P003")!.proposed.simpleInventory ?? rows.get("P003")!.current.simpleInventory).toBe("IN STOCK");

    const page = await getDiscontinuedListPage(VENDOR);
    expect(page.vendors.map((v) => v.vendorKey)).toContain(VENDOR);
    expect(page.vendor?.vendorKey).toBe(VENDOR);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ source: "vendor_file", vendorPhase: "Discontinued", revivedAt: null });
    expect(page.items[0]!.miva[0]).toMatchObject({ productCode: "P002", dsInvMgt: "1" });
    expect(page.items[0]!.lastRun[0]).toMatchObject({ vendorQty: "3", proposedStatus: "NO LONGER AVAILABLE" });
  });

  it("bringing it back stores it and makes the next run treat it as active, even though the file still says Discontinued", async () => {
    const key = (await getDiscontinuedListPage(VENDOR)).items[0]!.normalizedUpc;
    const stored = await setDiscontinuedItemBroughtBack(key, true, userId, VENDOR);
    expect(stored).toMatchObject({ source: "vendor_file", revivedBy: userId });

    const rows = await runOnce(true);
    expect(rows.get("P002")!.proposed.simpleInventory).toBe("SOLD OUT");
    expect(rows.get("P002")!.productPhase).toBe(BROUGHT_BACK_PHASE);

    const page = await getDiscontinuedListPage(VENDOR);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ source: "vendor_file", revivedByName: "t@example.com" });
  });

  it("undo makes the next run follow the vendor's status again, and an item nobody flags cannot be brought back", async () => {
    const key = (await getDiscontinuedListPage(VENDOR)).items[0]!.normalizedUpc;
    await setDiscontinuedItemBroughtBack(key, false, userId, VENDOR);
    const rows = await runOnce(true);
    expect(rows.get("P002")!.proposed.simpleInventory).toBe("NO LONGER AVAILABLE");
    await expect(setDiscontinuedItemBroughtBack("999999999999", true, userId, VENDOR)).rejects.toMatchObject({ name: "NotFoundError" });
  });
});
