import { getRepository } from "../db";
import { environmentOf, type ChatTarget } from "./targets";

/**
 * Per-target chat settings, kept in the hub's existing app_settings table. The bot ships switched OFF for
 * every target: deploying the code changes nothing until someone turns a target on.
 */
const enabledKey = (target: ChatTarget) => `chat_enabled:${target}`;
const retentionKey = (target: ChatTarget) => `chat_retention_days:${target}`;
const MONTHLY_CAP_KEY = "chat_monthly_cap_usd";

export const DEFAULT_RETENTION_DAYS = { live: 90, dev: 14 } as const;
export const DEFAULT_MONTHLY_CAP_USD = 25;

export async function isChatEnabled(target: ChatTarget): Promise<boolean> {
  return (await getRepository().getAppSetting(enabledKey(target))) === "on";
}

export async function setChatEnabled(target: ChatTarget, enabled: boolean): Promise<boolean> {
  await getRepository().setAppSetting(enabledKey(target), enabled ? "on" : "off");
  return enabled;
}

/** How many days chats are kept: 90 for live and 14 for dev unless someone changed it. */
export async function getRetentionDays(target: ChatTarget): Promise<number> {
  const raw = await getRepository().getAppSetting(retentionKey(target));
  const n = raw === null ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : DEFAULT_RETENTION_DAYS[environmentOf(target)];
}

export async function setRetentionDays(target: ChatTarget, days: number): Promise<number> {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new RangeError("Retention must be a whole number of days from 1 to 365.");
  await getRepository().setAppSetting(retentionKey(target), String(days));
  return days;
}

/** Monthly AI spend cap in dollars, across all targets. */
export async function getMonthlyCapUsd(): Promise<number> {
  const raw = await getRepository().getAppSetting(MONTHLY_CAP_KEY);
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MONTHLY_CAP_USD;
}

export async function setMonthlyCapUsd(usd: number): Promise<number> {
  if (!Number.isFinite(usd) || usd <= 0 || usd > 100000) throw new RangeError("The monthly cap must be a positive dollar amount.");
  await getRepository().setAppSetting(MONTHLY_CAP_KEY, String(usd));
  return usd;
}
