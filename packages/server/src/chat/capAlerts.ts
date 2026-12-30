import { getRepository } from "../db";
import { deliverEmail } from "../mail/deliverEmail";
import { getResendClient } from "../mail/resendClient";
import { getAlertEmails } from "./chatSettings";

export type CapLevel = "cap" | "hard";

export interface CapAlertInfo {
  level: CapLevel;
  spendUsd: number;
  capUsd: number;
  hardStopUsd: number;
}

export type SendCapAlert = (info: CapAlertInfo) => Promise<void>;

const usd = (n: number) => `$${n.toFixed(2)}`;

/** The email text. Plain words and no links to anything but the hub, so it is safe to forward. */
export function renderCapAlert(info: CapAlertInfo, appUrl: string): { subject: string; text: string; html: string } {
  const reachedCap = info.level === "cap";
  const subject = reachedCap
    ? `Chatbot AI spending reached the ${usd(info.capUsd)} monthly cap`
    : `Chatbot stopped answering: AI spending reached the ${usd(info.hardStopUsd)} hard stop`;
  const lines = reachedCap
    ? [
        `The chatbots have spent ${usd(info.spendUsd)} on the AI account this month, which is the monthly cap of ${usd(info.capUsd)}.`,
        `The bots are still answering. They will stop only if spending reaches ${usd(info.hardStopUsd)}.`,
        "To keep going past that, raise the cap in the hub under Chatbot > Settings.",
      ]
    : [
        `The chatbots have spent ${usd(info.spendUsd)} on the AI account this month. That is the hard stop of ${usd(info.hardStopUsd)} (the ${usd(info.capUsd)} cap plus the extra room).`,
        "The bots have stopped answering and visitors see the contact-form message instead. They start again on the first of next month.",
        "To bring them back sooner, raise the cap in the hub under Chatbot > Settings.",
      ];
  const settingsUrl = `${appUrl.replace(/\/$/, "")}/chatbot`;
  const text = `${lines.join("\n\n")}\n\nChatbot settings: ${settingsUrl}\n\nRegards,\nAIS Inventory System\n`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;">${lines.map((l) => `<p>${l}</p>`).join("")}<p><a href="${settingsUrl}">Open the chatbot settings</a></p><p>Regards,<br>AIS Inventory System</p></div>`;
  return { subject, text, html };
}

/** Sends through Resend to the saved alert list. Never throws: an alert that cannot send must not break a chat. */
export const sendCapAlertEmail: SendCapAlert = async (info) => {
  try {
    const resend = getResendClient();
    if (!resend) return;
    const to = await getAlertEmails();
    if (to.length === 0) return;
    const { subject, text, html } = renderCapAlert(info, process.env.APP_BASE_URL || "https://hub.delutti.com");
    await deliverEmail(resend, { to, subject, text, html });
  } catch (err) {
    console.error("Could not send the chatbot spending alert:", err instanceof Error ? err.message : err);
  }
};

/**
 * Sends the alert for this level once per month. The "already sent" mark is saved first so two chats arriving at the
 * same moment send one email, not two. A failed email is not retried this month (it is also in the Activity Log).
 */
export async function alertOncePerMonth(info: CapAlertInfo, monthKey: string, send: SendCapAlert): Promise<boolean> {
  const key = `chat_cap_alert:${monthKey}:${info.level}`;
  const repo = getRepository();
  if ((await repo.getAppSetting(key)) !== null) return false;
  await repo.setAppSetting(key, new Date().toISOString());
  await send(info);
  return true;
}
