import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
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
let featureOn = true;
vi.mock("../domain/featureFlags", () => ({ isFeatureEnabled: async () => featureOn }));

import { checkAutopilotHealth, renderOffAlertHtml, renderOffAlertSubject, renderOffAlertText } from "./healthCheck";
import { setAutopilotMode } from "./settings";
import { isAutopilotReportSubject } from "./reportGuard";

// 2027-01-05 is in Eastern Standard Time (UTC-5): 11:00 UTC is 6:00 AM, 13:00 UTC is 8:00 AM.
const at = (day: number, utcHour: number) => new Date(Date.UTC(2027, 0, day, utcHour, 0));

let tmp: string;
let sent: number;
const deps = {
  sendOffAlert: async () => {
    sent++;
  },
};

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "health-"));
  repo = new SqliteRepository(path.join(tmp, "test.db"));
  await repo.init();
});

afterAll(async () => {
  await repo.close();
  rmSync(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  sent = 0;
  featureOn = true;
  await repo.setAppSetting("autopilot_off_alert_last_day", "");
  await repo.setAppSetting("autopilot_mode", "off");
  await repo.setAppSetting("autopilot_enabled_since", "2026-12-24T00:00:00.000Z");
});

describe("checkAutopilotHealth", () => {
  it("emails once after 7:00 AM Eastern while autopilot is off, then stays quiet for the rest of the day", async () => {
    expect(await checkAutopilotHealth(at(5, 13), deps)).toBe(true);
    expect(await checkAutopilotHealth(at(5, 14), deps)).toBe(false);
    expect(await checkAutopilotHealth(at(5, 20), deps)).toBe(false);
    expect(sent).toBe(1);
  });

  it("emails again the next morning if it is still off", async () => {
    await checkAutopilotHealth(at(5, 13), deps);
    expect(await checkAutopilotHealth(at(6, 13), deps)).toBe(true);
    expect(sent).toBe(2);
  });

  it("waits until 7:00 AM Eastern", async () => {
    expect(await checkAutopilotHealth(at(5, 11), deps)).toBe(false);
    expect(sent).toBe(0);
    expect(await checkAutopilotHealth(at(5, 12), deps)).toBe(true);
    expect(sent).toBe(1);
  });

  it("stays quiet while autopilot is on", async () => {
    await setAutopilotMode("review");
    expect(await checkAutopilotHealth(at(5, 13), deps)).toBe(false);
    expect(sent).toBe(0);
  });

  it("stays quiet if autopilot was never switched on (nothing was lost)", async () => {
    const original = repo;
    const fresh = new SqliteRepository(path.join(tmp, "fresh.db"));
    await fresh.init();
    repo = fresh;
    try {
      expect(await fresh.getAppSetting("autopilot_enabled_since")).toBeNull();
      expect(await checkAutopilotHealth(at(5, 13), deps)).toBe(false);
      expect(sent).toBe(0);
    } finally {
      repo = original;
      await fresh.close();
    }
  });

  it("stays quiet when the whole autopilot feature is turned off", async () => {
    featureOn = false;
    expect(await checkAutopilotHealth(at(5, 13), deps)).toBe(false);
    expect(sent).toBe(0);
  });

  it("does not repeat after a failed send (the day is marked first)", async () => {
    const failing = {
      sendOffAlert: async () => {
        sent++;
        throw new Error("mail down");
      },
    };
    expect(await checkAutopilotHealth(at(5, 13), failing)).toBe(false);
    expect(await checkAutopilotHealth(at(5, 14), failing)).toBe(false);
    expect(sent).toBe(1);
  });
});

describe("the off alert email", () => {
  it("is recognised as autopilot's own mail so the mailbox reader never answers it", () => {
    expect(isAutopilotReportSubject(renderOffAlertSubject())).toBe(true);
  });

  it("explains what stops and how to turn it back on, with no em dashes", () => {
    for (const body of [renderOffAlertText(), renderOffAlertHtml()]) {
      expect(body).toMatch(/not read/);
      expect(body).toMatch(/Review only/);
      expect(body).toMatch(/\/settings\/autopilot/);
      expect(body).not.toContain("\u2014");
    }
  });
});
