import { getRepository, type ClearDataCounts, type ClearDataScope } from "../db";
import { easternNow } from "../autopilot/easternTime";
import { ValidationError } from "../errors";
import { clearData, previewClearData } from "./adminService";

/**
 * Automatic clean-up of old data, so nobody has to run Clear Data by hand
 * (Darren, 2026-12-18). Each category has its own checkbox and its own "keep
 * this many days"; whatever is checked runs once a night. It never touches the
 * activity log, users or vendor settings, and it deletes through the same
 * clearData the Clear Data page uses, so the two can never disagree.
 */
export interface AutoPurgeSettings {
  runHistory: boolean;
  runHistoryDays: number;
  catalog: boolean;
  catalogDays: number;
  /** Eastern time, 24-hour HH:MM. */
  time: string;
}

export interface AutoPurgeLastRun {
  at: string;
  /** Null when the run failed; see error. */
  counts: ClearDataCounts | null;
  error: string | null;
}

export interface AutoPurgeStatus {
  settings: AutoPurgeSettings;
  /** What the next run would delete if it ran right now (null when nothing is checked). */
  preview: ClearDataCounts | null;
  lastRun: AutoPurgeLastRun | null;
}

export const DEFAULT_AUTO_PURGE: AutoPurgeSettings = {
  // Off until someone ticks them: this deletes data, so it never starts by itself after a deploy.
  runHistory: false,
  runHistoryDays: 14,
  catalog: false,
  catalogDays: 30,
  time: "03:00",
};

/** Keeping less than a week is almost certainly a typo, and a typo here deletes data. */
export const MIN_AUTO_PURGE_DAYS = 7;
const MAX_AUTO_PURGE_DAYS = 3650;
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const KEY = {
  runHistory: "auto_purge_run_history",
  runHistoryDays: "auto_purge_run_history_days",
  catalog: "auto_purge_catalog",
  catalogDays: "auto_purge_catalog_days",
  time: "auto_purge_time",
  lastDay: "auto_purge_last_day",
  last: "auto_purge_last",
} as const;

function readDays(raw: string | null, fallback: number): number {
  const n = raw === null ? NaN : Number(raw);
  return Number.isInteger(n) && n >= MIN_AUTO_PURGE_DAYS && n <= MAX_AUTO_PURGE_DAYS ? n : fallback;
}

export async function getAutoPurgeSettings(): Promise<AutoPurgeSettings> {
  const repo = getRepository();
  const time = await repo.getAppSetting(KEY.time);
  return {
    runHistory: (await repo.getAppSetting(KEY.runHistory)) === "1",
    runHistoryDays: readDays(await repo.getAppSetting(KEY.runHistoryDays), DEFAULT_AUTO_PURGE.runHistoryDays),
    catalog: (await repo.getAppSetting(KEY.catalog)) === "1",
    catalogDays: readDays(await repo.getAppSetting(KEY.catalogDays), DEFAULT_AUTO_PURGE.catalogDays),
    time: time !== null && TIME_OF_DAY.test(time) ? time : DEFAULT_AUTO_PURGE.time,
  };
}

function checkDays(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_AUTO_PURGE_DAYS || value > MAX_AUTO_PURGE_DAYS) {
    throw new ValidationError(
      "INVALID_AUTO_PURGE_SETTINGS",
      `${label} must be a whole number of days, ${MIN_AUTO_PURGE_DAYS} or more.`,
    );
  }
  return value;
}

export async function setAutoPurgeSettings(input: unknown): Promise<AutoPurgeSettings> {
  const b = (input ?? {}) as Record<string, unknown>;
  if (typeof b.runHistory !== "boolean" || typeof b.catalog !== "boolean") {
    throw new ValidationError("INVALID_AUTO_PURGE_SETTINGS", "runHistory and catalog must each be true or false.");
  }
  const runHistoryDays = checkDays(b.runHistoryDays, "Run history days");
  const catalogDays = checkDays(b.catalogDays, "Miva catalog days");
  if (typeof b.time !== "string" || !TIME_OF_DAY.test(b.time)) {
    throw new ValidationError("INVALID_AUTO_PURGE_SETTINGS", "The time must be a time of day, such as 03:00.");
  }
  const repo = getRepository();
  await repo.setAppSetting(KEY.runHistory, b.runHistory ? "1" : "0");
  await repo.setAppSetting(KEY.runHistoryDays, String(runHistoryDays));
  await repo.setAppSetting(KEY.catalog, b.catalog ? "1" : "0");
  await repo.setAppSetting(KEY.catalogDays, String(catalogDays));
  await repo.setAppSetting(KEY.time, b.time);
  return { runHistory: b.runHistory, runHistoryDays, catalog: b.catalog, catalogDays, time: b.time };
}

/** The clear that the settings describe as of `now`, or null when nothing is checked. */
export function autoPurgeScope(settings: AutoPurgeSettings, now: Date): ClearDataScope | null {
  if (!settings.runHistory && !settings.catalog) return null;
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();
  return {
    runHistory: settings.runHistory,
    runHistoryBeforeDate: settings.runHistory ? before(settings.runHistoryDays) : null,
    catalog: settings.catalog,
    catalogBeforeDate: settings.catalog ? before(settings.catalogDays) : null,
    activityLog: false,
  };
}

export async function getAutoPurgeStatus(now: Date = new Date()): Promise<AutoPurgeStatus> {
  const settings = await getAutoPurgeSettings();
  const scope = autoPurgeScope(settings, now);
  const rawLast = await getRepository().getAppSetting(KEY.last);
  let lastRun: AutoPurgeLastRun | null = null;
  if (rawLast) {
    try {
      lastRun = JSON.parse(rawLast) as AutoPurgeLastRun;
    } catch {
      lastRun = null;
    }
  }
  return { settings, preview: scope ? await previewClearData(scope) : null, lastRun };
}

let running = false;

/**
 * Runs the clean-up if it is due: once per Eastern day, at the first check at or
 * after the set time. The day is marked before deleting, so a failure or restart
 * never repeats it that day. Returns true when it ran.
 */
export async function runAutoPurgeIfDue(now: Date = new Date()): Promise<boolean> {
  if (running) return false;
  running = true;
  try {
    const settings = await getAutoPurgeSettings();
    const scope = autoPurgeScope(settings, now);
    if (!scope) return false;
    const { day, time } = easternNow(now);
    if (time < settings.time) return false;
    const repo = getRepository();
    if ((await repo.getAppSetting(KEY.lastDay)) === day) return false;
    await repo.setAppSetting(KEY.lastDay, day);

    let last: AutoPurgeLastRun;
    try {
      const { deletedFileStoragePaths: _paths, ...counts } = await clearData(scope, null, true);
      last = { at: now.toISOString(), counts, error: null };
    } catch (err) {
      const text = err instanceof Error ? err.message : "Unknown error.";
      console.error("Automatic clean-up failed:", text);
      await repo.insertAuditLog({
        actorId: null,
        action: "DATA_CLEARED_AUTOMATIC_FAILED",
        entityType: "system",
        entityId: null,
        details: { error: text },
      });
      last = { at: now.toISOString(), counts: null, error: text };
    }
    await repo.setAppSetting(KEY.last, JSON.stringify(last));
    return true;
  } catch (err) {
    console.error("Automatic clean-up check failed:", err instanceof Error ? err.message : err);
    return false;
  } finally {
    running = false;
  }
}

const TICK_MS = 10 * 60 * 1000;

export function startAutoPurgeScheduler(): { stop: () => void } {
  const timer = setInterval(() => void runAutoPurgeIfDue(), TICK_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
