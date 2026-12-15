import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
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
vi.mock("../domain/featureFlags", () => ({ isFeatureEnabled: async () => true }));

import { runScheduledDownloads, type DownloadDeps } from "./scheduledDownload";
import { uploadFile } from "../domain/uploadService";
import { setVendorDownloadLink } from "../domain/vendorDownloadService";
import { getDownloadTime, setAutopilotMode, setDownloadTime, setVendorAutopilot } from "./settings";
import type { AutopilotReportData } from "./report";

const MIVA_CSV = path.resolve(__dirname, "../../test-fixtures/synthetic/Miva_synthetic_pre_import.csv");
const KH_CSV = Buffer.from(
  ['"﻿Item ID",UPC,QOH,Cost,MAP,Brand,Weight,Length,Width,Height,"Item Name"', 'KH1,000111111111,5,10,,"K&H Pet Products",1,1,1,1,"K&H Bed"'].join("\n"),
  "utf8",
);

// 2026-12-15 is in Eastern Standard Time (UTC-5).
const at = (day: number, utcHour: number, minute = 0) => new Date(Date.UTC(2026, 11, day, utcHour, minute));

let tmp: string;
let adminId: string;
let reports: AutopilotReportData[];
let fetches: number;
let serverDown = false;

const deps: DownloadDeps = {
  fetcher: async () => {
    fetches++;
    if (serverDown) return new Response("", { status: 500 });
    return new Response(KH_CSV, { headers: { "content-type": "application/csv" } });
  },
  pullSnapshot: async (userId) => uploadFile(readFileSync(MIVA_CSV), "miva-pull.csv", "miva_snapshot", userId, true),
  report: async (data) => {
    reports.push(data);
  },
  getMivaSite: async () => "development",
};

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "scheduled-"));
  process.env.UPLOAD_DIR = path.join(tmp, "files");
  repo = new SqliteRepository(path.join(tmp, "test.db"));
  await repo.init();
  adminId = (await repo.createUser({ email: "admin@example.com", role: "admin", passwordHash: "x" })).id;
  await setAutopilotMode("review");
});
afterAll(async () => {
  await repo.close();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.UPLOAD_DIR;
});
beforeEach(() => {
  reports = [];
  fetches = 0;
  serverDown = false;
});

describe("scheduled vendor downloads", () => {
  it("defaults to 7:00, validates the time, and needs a link before a vendor can be scheduled", async () => {
    expect(await getDownloadTime()).toBe("07:00");
    await expect(setDownloadTime("7am")).rejects.toMatchObject({ code: "INVALID_AUTOPILOT_SETTINGS" });
    await expect(setVendorAutopilot("kh", { downloadScheduled: true })).rejects.toMatchObject({ code: "INVALID_AUTOPILOT_SETTINGS" });
    await setVendorDownloadLink("kh", "https://example.test/feed.csv", adminId);
    await setVendorAutopilot("kh", { downloadScheduled: true });
  });

  it("waits for the set Eastern time", async () => {
    expect(await runScheduledDownloads(at(15, 11, 59), deps)).toBe(0);
    expect(fetches).toBe(0);
  });

  it("downloads, runs and reports once that day", async () => {
    expect(await runScheduledDownloads(at(15, 12, 0), deps)).toBe(1);
    expect(reports).toHaveLength(1);
    expect(["REVIEWED", "HELD"]).toContain(reports[0]!.outcome);
    expect(reports[0]!.runId).toBeTruthy();
    expect(await runScheduledDownloads(at(15, 15), deps)).toBe(0);
    expect(fetches).toBe(1);
  });

  it("skips an unchanged file the next day without emailing, but still records it", async () => {
    expect(await runScheduledDownloads(at(16, 12), deps)).toBe(1);
    expect(reports).toEqual([]);
    const [latest] = await repo.listAutopilotMessages(1);
    expect(latest!.outcome).toBe("DUPLICATE");
    expect(await repo.listRuns()).toHaveLength(1);
  });

  it("reports a failed download and does not retry it the same day", async () => {
    serverDown = true;
    expect(await runScheduledDownloads(at(17, 12), deps)).toBe(1);
    expect(reports[0]!.outcome).toBe("FAILED");
    expect(await runScheduledDownloads(at(17, 13), deps)).toBe(0);
    expect(fetches).toBe(1);
  });

  it("does nothing when autopilot is off", async () => {
    await setAutopilotMode("off");
    expect(await runScheduledDownloads(at(18, 12), deps)).toBe(0);
    expect(fetches).toBe(0);
  });
});
