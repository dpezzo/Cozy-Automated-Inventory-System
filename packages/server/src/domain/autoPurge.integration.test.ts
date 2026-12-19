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
let repo: SqliteRepository;
vi.mock("../db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db")>()),
  getRepository: () => repo,
}));

import { uploadFile } from "./uploadService";
import { createRun } from "./runService";
import { autoPurgeScope, getAutoPurgeSettings, getAutoPurgeStatus, runAutoPurgeIfDue, setAutoPurgeSettings } from "./autoPurge";

const FIXTURES = path.resolve(__dirname, "../../test-fixtures/synthetic");
const DAY_MS = 24 * 60 * 60 * 1000;
let tmp: string;
let userId: string;

const sql = () => (repo as unknown as { conn(): { prepare(q: string): { run(...a: unknown[]): void } } }).conn();
const ago = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();
/** A real calendar day (offset from today) at a given UTC hour. 12:00 UTC is 7 or 8 AM Eastern; 06:00 UTC is 1 or 2 AM Eastern. */
const at = (dayOffset: number, utcHour: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + dayOffset, utcHour));
};

const settings = (over: Record<string, unknown> = {}) => ({
  runHistory: false,
  runHistoryDays: 14,
  catalog: false,
  catalogDays: 30,
  time: "03:00",
  ...over,
});

let oldRunId: string;
let newRunId: string;
let oldCatalogId: string;
let newCatalogId: string;

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "autopurge-"));
  process.env.UPLOAD_DIR = path.join(tmp, "files");
  repo = new SqliteRepository(path.join(tmp, "test.db"));
  await repo.init();
  userId = (await repo.createUser({ email: "t@example.com", role: "admin", passwordHash: "x" })).id;

  const miva = await uploadFile(readFileSync(path.join(FIXTURES, "Miva_synthetic_pre_import.csv")), "miva.csv", "miva_snapshot", userId, true);
  const olliix = await uploadFile(readFileSync(path.join(FIXTURES, "Olliix_synthetic_inventory.xlsx")), "olliix.xlsx", "olliix_workbook", userId, true);
  const input = { vendorFileId: olliix.file.id, mivaFileId: miva.file.id, createdBy: userId };
  oldRunId = (await createRun({ ...input, runDate: { year: 2026, month: 11, day: 1 } })).id;
  newRunId = (await createRun({ ...input, runDate: { year: 2026, month: 11, day: 2 }, confirmDuplicate: true })).id;
  sql().prepare("UPDATE runs SET created_at = ? WHERE id = ?").run(ago(20), oldRunId);

  // Two catalog snapshots that no run uses: one 45 days old, one 10 days old.
  const post = readFileSync(path.join(FIXTURES, "Miva_synthetic_post_import.csv"));
  oldCatalogId = (await uploadFile(post, "old.csv", "miva_snapshot", userId, true)).file.id;
  const edited = Buffer.from(post.toString("utf8").replace("Fixture P001", "Fixture P001 renamed"), "utf8");
  newCatalogId = (await uploadFile(edited, "new.csv", "miva_snapshot", userId, true)).file.id;
  expect(oldCatalogId).not.toBe(newCatalogId);
  sql().prepare("UPDATE files SET uploaded_at = ? WHERE id = ?").run(ago(45), oldCatalogId);
  sql().prepare("UPDATE files SET uploaded_at = ? WHERE id = ?").run(ago(10), newCatalogId);
});
afterAll(async () => {
  await repo.close();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.UPLOAD_DIR;
});

const runIds = async () => (await repo.listRuns()).map((r) => r.id);

describe("automatic clean-up of old data", () => {
  it("starts switched off with 14 days for runs and 30 for the catalog, and refuses unsafe values", async () => {
    expect(await getAutoPurgeSettings()).toEqual(settings());
    await expect(setAutoPurgeSettings(settings({ runHistoryDays: 6 }))).rejects.toMatchObject({ code: "INVALID_AUTO_PURGE_SETTINGS" });
    await expect(setAutoPurgeSettings(settings({ catalogDays: 14.5 }))).rejects.toMatchObject({ code: "INVALID_AUTO_PURGE_SETTINGS" });
    await expect(setAutoPurgeSettings(settings({ time: "3am" }))).rejects.toMatchObject({ code: "INVALID_AUTO_PURGE_SETTINGS" });
    await expect(setAutoPurgeSettings(settings({ runHistory: "yes" }))).rejects.toMatchObject({ code: "INVALID_AUTO_PURGE_SETTINGS" });
    expect(await getAutoPurgeSettings()).toEqual(settings());
  });

  it("builds a scope from only what is checked, never including the activity log", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    expect(autoPurgeScope({ ...settings(), runHistory: false, catalog: false } as never, now)).toBeNull();
    const scope = autoPurgeScope({ ...settings(), runHistory: true, catalog: false } as never, now)!;
    expect(scope).toMatchObject({ runHistory: true, runHistoryBeforeDate: "2026-12-04T12:00:00.000Z", catalog: false, activityLog: false });
    const both = autoPurgeScope({ ...settings(), runHistory: true, catalog: true } as never, now)!;
    expect(both.catalogBeforeDate).toBe("2026-11-18T12:00:00.000Z");
  });

  it("does nothing while nothing is checked", async () => {
    expect(await runAutoPurgeIfDue(at(0, 12))).toBe(false);
    expect(await runIds()).toHaveLength(2);
  });

  it("waits for the set time, then deletes only runs older than the cutoff, once per day, and leaves the catalog alone", async () => {
    await setAutoPurgeSettings(settings({ runHistory: true }));

    // 1-2 AM Eastern: not due yet.
    expect(await runAutoPurgeIfDue(at(0, 6))).toBe(false);
    expect(await runIds()).toHaveLength(2);

    // The status preview shows what the next run would take.
    expect((await getAutoPurgeStatus(at(0, 12))).preview).toMatchObject({ runs: 1 });

    expect(await runAutoPurgeIfDue(at(0, 12))).toBe(true);
    expect(await runIds()).toEqual([newRunId]);
    // The catalog box was not checked, so even the 45-day-old snapshot stays.
    expect(await repo.findFileById(oldCatalogId)).not.toBeNull();

    // Same day again: marked as done, so it does not run twice.
    expect(await runAutoPurgeIfDue(at(0, 18))).toBe(false);

    const audit = (await repo.listAuditLog(50)).find((e) => e.action === "DATA_CLEARED_AUTOMATIC");
    expect(audit).toBeDefined();
    expect(audit!.actorId).toBeNull();
    expect(audit!.details).toMatchObject({ automatic: true, runs: 1 });
    const status = await getAutoPurgeStatus(at(0, 12));
    expect(status.lastRun).toMatchObject({ error: null, counts: { runs: 1 } });
  });

  it("clears only catalog snapshots older than the catalog days, and never one a kept run still uses", async () => {
    await setAutoPurgeSettings(settings({ runHistory: true, catalog: true }));
    expect(await runAutoPurgeIfDue(at(1, 12))).toBe(true);

    expect(await repo.findFileById(oldCatalogId)).toBeNull();
    expect(await repo.findFileById(newCatalogId)).not.toBeNull();
    // The kept run's own Miva snapshot is far older than nothing here, but it is still in use, so it survives.
    const kept = (await repo.listRuns()).find((r) => r.id === newRunId)!;
    expect(await repo.findFileById(kept.mivaFileId)).not.toBeNull();
    expect(await runIds()).toEqual([newRunId]);
  });

  it("never touches the activity log or users", async () => {
    expect((await repo.listAuditLog(500)).length).toBeGreaterThan(0);
    expect(await repo.findUserByEmail("t@example.com")).not.toBeNull();
  });
});
