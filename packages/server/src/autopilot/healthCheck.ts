import { getRepository } from "../db";
import { isFeatureEnabled } from "../domain/featureFlags";
import { deliverEmail } from "../mail/deliverEmail";
import { getResendClient } from "../mail/resendClient";
import { easternNow } from "./easternTime";
import { appBaseUrl, listAdminRecipients } from "./report";
import { allowReport, AUTOPILOT_REPORT_HEADER } from "./reportGuard";
import { getAutopilotMode, getEnabledSince } from "./settings";

const TICK_MS = 5 * 60 * 1000;
/** Eastern time of day after which the daily "Autopilot is off" email goes out. */
export const OFF_ALERT_TIME = "07:00";
const LAST_DAY_KEY = "autopilot_off_alert_last_day";

export function renderOffAlertSubject(): string {
  // Starts with "Autopilot:" so the mailbox reader recognises it as our own mail and never answers it.
  return "Autopilot: it is switched off";
}

export function renderOffAlertText(): string {
  return [
    "Autopilot is switched OFF.",
    "",
    "While it is off, vendor emails sent to the inventory mailbox are not read and the daily scheduled downloads (such as K&H) do not run.",
    "",
    "To turn it back on, open the Autopilot page and choose Review only. The emails that arrived in the meantime are picked up on the next check:",
    `${appBaseUrl()}/settings/autopilot`,
    "",
    "If it is off on purpose, you can ignore this. You will get one of these emails each morning while it stays off.",
  ].join("\n");
}

export function renderOffAlertHtml(): string {
  const url = `${appBaseUrl()}/settings/autopilot`;
  return (
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;">` +
    `<h2 style="margin:0 0 12px;font-size:18px;">Autopilot is switched OFF</h2>` +
    `<p style="margin:0 0 10px;">While it is off, vendor emails sent to the inventory mailbox are not read and the daily scheduled downloads (such as K&amp;H) do not run.</p>` +
    `<p style="margin:0 0 10px;">To turn it back on, open the <a href="${url}">Autopilot page</a> and choose Review only. The emails that arrived in the meantime are picked up on the next check.</p>` +
    `<p style="margin:12px 0 0;color:#666;">If it is off on purpose, you can ignore this. You will get one of these emails each morning while it stays off.</p>` +
    `</div>`
  );
}

export interface HealthDeps {
  sendOffAlert: () => Promise<void>;
}

/** Emails the admins. Goes through the same hourly cap and auto-reply headers as every other autopilot email. Never throws. */
export async function sendOffAlert(): Promise<void> {
  try {
    const resend = getResendClient();
    if (!resend) return;
    const to = await listAdminRecipients();
    if (to.length === 0) return;
    if (!allowReport()) {
      console.error("Autopilot off alert not sent: the hourly report cap is in effect.");
      return;
    }
    await deliverEmail(resend, {
      to,
      subject: renderOffAlertSubject(),
      html: renderOffAlertHtml(),
      text: renderOffAlertText(),
      headers: { [AUTOPILOT_REPORT_HEADER]: "1", "Auto-Submitted": "auto-generated" },
    });
  } catch (err) {
    console.error("Failed to send the autopilot off alert:", err instanceof Error ? err.message : err);
  }
}

export const defaultHealthDeps: HealthDeps = { sendOffAlert };

/**
 * Sends the "Autopilot is off" email, at most once per Eastern day and only after 7:00 AM.
 * Stays quiet if autopilot has never been switched on (nothing was lost) or the whole feature is off.
 * The day is marked before sending, so a failure or restart never produces a second email. Returns true when it sent.
 */
export async function checkAutopilotHealth(now: Date = new Date(), deps: HealthDeps = defaultHealthDeps): Promise<boolean> {
  try {
    if (!(await isFeatureEnabled("autopilot"))) return false;
    if ((await getAutopilotMode()) !== "off") return false;
    if ((await getEnabledSince()) === null) return false;
    const { day, time } = easternNow(now);
    if (time < OFF_ALERT_TIME) return false;
    const repo = getRepository();
    if ((await repo.getAppSetting(LAST_DAY_KEY)) === day) return false;
    await repo.setAppSetting(LAST_DAY_KEY, day);
    await deps.sendOffAlert();
    return true;
  } catch (err) {
    console.error("Autopilot health check failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

export function startAutopilotHealthCheck(): { stop: () => void } {
  const timer = setInterval(() => void checkAutopilotHealth(), TICK_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
