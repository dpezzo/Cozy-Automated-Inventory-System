import { getRepository } from "../db";
import { ValidationError } from "../errors";

/**
 * How far back the file dropdowns reach (vendor inventory files and Miva
 * snapshots on Home, the snapshot dropdown on the Miva Catalog page). Display
 * only: nothing is deleted. Deleting old data is the Automatic clean-up's job.
 * Darren, 2026-12-18: start at 30 days.
 */
export const DEFAULT_PICKER_HISTORY_DAYS = 30;
const MIN_DAYS = 1;
const MAX_DAYS = 3650;
const KEY = "picker_history_days";
const DAY_MS = 24 * 60 * 60 * 1000;

export async function getPickerHistoryDays(): Promise<number> {
  const raw = await getRepository().getAppSetting(KEY);
  const n = raw === null ? NaN : Number(raw);
  return Number.isInteger(n) && n >= MIN_DAYS && n <= MAX_DAYS ? n : DEFAULT_PICKER_HISTORY_DAYS;
}

export async function setPickerHistoryDays(input: unknown): Promise<number> {
  const days = (input as { days?: unknown } | null)?.days;
  if (typeof days !== "number" || !Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) {
    throw new ValidationError("INVALID_PICKER_HISTORY", `Days must be a whole number from ${MIN_DAYS} to ${MAX_DAYS}.`);
  }
  await getRepository().setAppSetting(KEY, String(days));
  return days;
}

/** ISO time of the oldest upload the dropdowns should show. */
export async function pickerHistoryCutoff(now: Date = new Date()): Promise<string> {
  return new Date(now.getTime() - (await getPickerHistoryDays()) * DAY_MS).toISOString();
}
