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

const CAP_BUFFER_KEY = "chat_cap_buffer_usd";
const ALERT_EMAILS_KEY = "chat_alert_emails";

/** Extra dollars past the monthly cap before the bot actually stops. The cap itself only sends an alert. */
export const DEFAULT_CAP_BUFFER_USD = 10;
/** Who is emailed when spending reaches the cap and again if it reaches the hard stop. Editable in the admin. */
export const DEFAULT_ALERT_EMAILS = ["cale@delutti.com", "dpezzo@gmail.com"];
const EMAIL_SHAPE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

export async function getCapBufferUsd(): Promise<number> {
  const raw = await getRepository().getAppSetting(CAP_BUFFER_KEY);
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_CAP_BUFFER_USD;
}

export async function setCapBufferUsd(usd: number): Promise<number> {
  if (!Number.isFinite(usd) || usd < 0 || usd > 100000) throw new RangeError("The extra room must be zero or a positive dollar amount.");
  await getRepository().setAppSetting(CAP_BUFFER_KEY, String(usd));
  return usd;
}

export async function getAlertEmails(): Promise<string[]> {
  const raw = await getRepository().getAppSetting(ALERT_EMAILS_KEY);
  if (raw === null) return [...DEFAULT_ALERT_EMAILS];
  try {
    const list = JSON.parse(raw);
    if (Array.isArray(list)) return list.filter((e): e is string => typeof e === "string" && EMAIL_SHAPE.test(e));
  } catch {
    // fall through to the default
  }
  return [...DEFAULT_ALERT_EMAILS];
}

export async function setAlertEmails(emails: unknown): Promise<string[]> {
  const list = (Array.isArray(emails) ? emails : String(emails ?? "").split(/[\s,;]+/))
    .map((e) => String(e).trim().toLowerCase())
    .filter(Boolean);
  const unique = [...new Set(list)];
  if (unique.length === 0 || unique.length > 10) throw new RangeError("Give between 1 and 10 email addresses.");
  const bad = unique.find((e) => !EMAIL_SHAPE.test(e));
  if (bad) throw new RangeError(`"${bad}" is not an email address.`);
  await getRepository().setAppSetting(ALERT_EMAILS_KEY, JSON.stringify(unique));
  return unique;
}
