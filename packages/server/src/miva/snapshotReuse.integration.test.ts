import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SqliteRepository } from "../db/sqliteRepository";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});
let repo: SqliteRepository;
vi.mock("../db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db")>()),
  getRepository: () => repo,
}));
const pull = vi.fn();
vi.mock("./mivaProducts", () => ({ pullMivaSnapshotFromApi: (...a: unknown[]) => pull(...a) }));

import { uploadFile } from "../domain/uploadService";
import { pullMivaSnapshotUnlessRecent } from "./snapshotReuse";
import { getPickerHistoryDays, setPickerHistoryDays } from "../domain/pickerHistory";

const FIXTURES = path.resolve(__dirname, "../../test-fixtures/synthetic");
let userId: string;
let fileId: string;

beforeAll(async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "reuse-"));
  process.env.UPLOAD_DIR = path.join(tmp, "files");
  repo = new SqliteRepository(path.join(tmp, "test.db"));
  await repo.init();
  userId = (await repo.createUser({ email: "t@example.com", role: "admin", passwordHash: "x" })).id;
  const site = await repo.getMivaActiveSite();
  const r = await uploadFile(readFileSync(path.join(FIXTURES, "Miva_synthetic_pre_import.csv")), "miva-api-pull.csv", "miva_snapshot", userId, true, site);
  fileId = r.file.id;
});

describe("pullMivaSnapshotUnlessRecent", () => {
  it("reuses a pull under an hour old", async () => {
    const r = await pullMivaSnapshotUnlessRecent(userId, new Date(Date.now() + 30 * 60 * 1000));
    expect(r.file.id).toBe(fileId);
    expect(pull).not.toHaveBeenCalled();
  });

  it("pulls again once the newest pull is over an hour old", async () => {
    pull.mockResolvedValue({ file: { id: "fresh" }, duplicateOf: null });
    const r = await pullMivaSnapshotUnlessRecent(userId, new Date(Date.now() + 61 * 60 * 1000));
    expect(r.file.id).toBe("fresh");
    expect(pull).toHaveBeenCalledOnce();
  });
});

describe("picker history setting", () => {
  it("defaults to 30 days, saves, and rejects nonsense", async () => {
    expect(await getPickerHistoryDays()).toBe(30);
    expect(await setPickerHistoryDays({ days: 14 })).toBe(14);
    expect(await getPickerHistoryDays()).toBe(14);
    await expect(setPickerHistoryDays({ days: 0 })).rejects.toThrow();
  });
});
