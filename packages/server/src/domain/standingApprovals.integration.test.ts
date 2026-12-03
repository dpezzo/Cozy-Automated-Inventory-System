import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SqliteRepository } from "../db/sqliteRepository";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});
// Real SQLite: a shared-key group approved "for future runs", end to end across runs.
let repo: SqliteRepository;
vi.mock("../db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db")>()),
  getRepository: () => repo,
}));

import { uploadFile, uploadVendorFileAutoDetect } from "./uploadService";
import { createRun, setRowDecision } from "./runService";
import { createVendorConfig } from "./vendorConfigService";
import { revokeStandingApproval } from "./standingApprovalService";

const BASE = readFileSync(path.resolve(__dirname, "../../test-fixtures/synthetic/Miva_synthetic_pre_import.csv"), "utf8").split(/\r?\n/).join("\n").trimEnd();
// A second product carrying P002's GTIN, like the K&H heated pad listed under three product codes.
const MIVA_A = Buffer.from(`${BASE}\nP002B,Fixture P002B,IN STOCK,in stock,Yes,000000000002,MPN-P002B,Serta,,,1\n`);
// Same, but P002B's MPN changed: the approval must stop applying.
const MIVA_B = Buffer.from(`${BASE}\nP002B,Fixture P002B,IN STOCK,in stock,Yes,000000000002,MPN-CHANGED,Serta,,,1\n`);
const VENDOR = "shared-co";
const FILE = Buffer.from(["Barcode,On Hand", "000000000002,3"].join("\n"));

let tmp: string;
let userId: string;
let mivaA: string;
let mivaB: string;

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "standing-approvals-"));
  process.env.UPLOAD_DIR = path.join(tmp, "files");
  repo = new SqliteRepository(path.join(tmp, "test.db"));
  await repo.init();
  userId = (await repo.createUser({ email: "t@example.com", role: "admin", passwordHash: "x" })).id;
  mivaA = (await uploadFile(MIVA_A, "miva-a.csv", "miva_snapshot", userId, true)).file.id;
  mivaB = (await uploadFile(MIVA_B, "miva-b.csv", "miva_snapshot", userId, true)).file.id;
  await createVendorConfig(
    {
      vendorKey: VENDOR,
      vendorLabel: "Shared Co",
      inStockThreshold: 6,
      timezone: "America/New_York",
      brandAllowlist: ["Serta"],
      matchStrategy: "upc-to-gtin",
      fileShape: "simple_csv",
      columnMapping: { identifierColumn: "Barcode", identifierType: "upc", quantityColumn: "On Hand" },
    },
    userId,
  );
  await repo.updateVendorConfig(VENDOR, { updateAllOnSharedKey: true });
});
afterAll(async () => {
  await repo.close();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.UPLOAD_DIR;
});

async function run(mivaFileId: string) {
  const vendorFile = await uploadVendorFileAutoDetect(FILE, "shared.csv", userId, true);
  const r = await createRun({ vendorFileId: vendorFile.file.id, mivaFileId, runDate: { year: 2026, month: 12, day: 2 }, createdBy: userId, confirmDuplicate: true });
  const views = await repo.listRunRows(r.id);
  return { runId: r.id, byCode: new Map(views.filter((v) => v.row.productCode === "P002" || v.row.productCode === "P002B").map((v) => [v.row.productCode!, v])) };
}

describe("standing approvals for a shared SKU/UPC group", () => {
  it("only a final approver can approve for future runs; then later identical runs auto-approve the whole group", async () => {
    const first = await run(mivaA);
    const p002 = first.byCode.get("P002")!;
    expect(p002.row.reviewClass).toBe("WARNING");
    expect(p002.row.warningCodes).toEqual(["SHARED_MIVA_KEY"]);
    expect(p002.row.standingApproval?.fingerprint).toBe(first.byCode.get("P002B")!.row.standingApproval?.fingerprint);

    await expect(setRowDecision(first.runId, p002.row.id, "APPROVED_WARNING_ACK", userId, true)).rejects.toThrow(/final approver/);

    await repo.updateUser(userId, { isFinalApprover: true });
    await setRowDecision(first.runId, p002.row.id, "APPROVED_WARNING_ACK", userId, true);
    const after = (await repo.listRunRows(first.runId)).filter((v) => v.row.productCode?.startsWith("P002"));
    expect(after.map((v) => v.decision.status)).toEqual(["APPROVED_WARNING_ACK", "APPROVED_WARNING_ACK"]);

    const second = await run(mivaA);
    for (const code of ["P002", "P002B"]) {
      const v = second.byCode.get(code)!;
      expect(v.decision.status).toBe("APPROVED_WARNING_ACK");
      expect(v.decision.standingApprovalId).not.toBeNull();
    }
  });

  it("a changed MPN on one product in the group breaks the approval", async () => {
    const third = await run(mivaB);
    expect([...third.byCode.values()].map((v) => v.decision.status)).toEqual(["PENDING", "PENDING"]);
  });

  it("a person changing an auto-approved row clears the link; revoking stops future auto-approvals", async () => {
    const fourth = await run(mivaA);
    const p002 = fourth.byCode.get("P002")!;
    await setRowDecision(fourth.runId, p002.row.id, "REJECTED", userId);
    const rejected = await repo.getRunRow(fourth.runId, p002.row.id);
    expect(rejected!.decision.standingApprovalId).toBeNull();

    await revokeStandingApproval(p002.decision.standingApprovalId!, userId);
    const fifth = await run(mivaA);
    expect([...fifth.byCode.values()].map((v) => v.decision.status)).toEqual(["PENDING", "PENDING"]);
  });
});
