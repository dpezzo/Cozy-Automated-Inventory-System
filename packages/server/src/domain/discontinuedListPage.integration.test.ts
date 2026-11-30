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
// Real SQLite and real file storage in a temp dir, so the snapshot is read back from disk and a real run is created.
let repo: SqliteRepository;
vi.mock("../db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db")>()),
  getRepository: () => repo,
}));

import { uploadFile } from "./uploadService";
import { createRun } from "./runService";
import { getDiscontinuedListPage } from "./discontinuedListService";

const FIXTURES = path.resolve(__dirname, "../../test-fixtures/synthetic");
let tmp: string;
let userId: string;

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "disc-page-"));
  process.env.UPLOAD_DIR = path.join(tmp, "files");
  repo = new SqliteRepository(path.join(tmp, "test.db"));
  await repo.init();
  userId = (await repo.createUser({ email: "t@example.com", role: "admin", passwordHash: "x" })).id;
});
afterAll(async () => {
  await repo.close();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.UPLOAD_DIR;
});

describe("Discontinued List page cross-reference", () => {
  it("shows each listed UPC's Miva product(s) from the latest snapshot and what the latest Olliix run saw and proposed", async () => {
    const miva = await uploadFile(readFileSync(path.join(FIXTURES, "Miva_synthetic_pre_import.csv")), "miva.csv", "miva_snapshot", userId, true);
    const olliix = await uploadFile(readFileSync(path.join(FIXTURES, "Olliix_synthetic_inventory.xlsx")), "olliix.xlsx", "olliix_workbook", userId, true);
    const run = await createRun({ vendorFileId: olliix.file.id, mivaFileId: miva.file.id, runDate: { year: 2026, month: 11, day: 29 }, createdBy: userId });

    // Put a UPC the run matched onto the list, plus one nobody has.
    const matched = (await repo.listRunRows(run.id)).find((r) => r.row.matchOutcome === "MATCHED" && r.row.normalizedUpc)!.row;
    const listFile = (await uploadFile(readFileSync(path.join(FIXTURES, "Miva_synthetic_post_import.csv")), "x.csv", "miva_snapshot", userId, true)).file;
    await repo.upsertDiscontinuedItems(
      "olliix",
      [
        { normalizedUpc: matched.normalizedUpc!, itemNo: "A", description: null, division: null, category: null, discontinuedDate: "2026-11-20" },
        { normalizedUpc: "123456789999", itemNo: "B", description: null, division: null, category: null, discontinuedDate: "2026-11-20" },
      ],
      listFile.id,
    );

    const page = await getDiscontinuedListPage();
    expect(page.latestRun?.id).toBe(run.id);
    expect(page.mivaSnapshot).not.toBeNull();

    const hit = page.items.find((i) => i.itemNo === "A")!;
    expect(hit.miva.length).toBeGreaterThan(0);
    expect(hit.miva[0]).toMatchObject({ productCode: matched.productCode });
    expect(hit.lastRun[0]).toMatchObject({ productCode: matched.productCode, vendorQty: matched.totalQtyRaw, matchOutcome: "MATCHED", decision: "PENDING" });

    const miss = page.items.find((i) => i.itemNo === "B")!;
    expect(miss).toMatchObject({ miva: [], lastRun: [] });
  });
});
