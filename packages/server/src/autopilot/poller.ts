import { ImapInboxSource, imapConfigFromEnv, type InboxSource } from "./inbox";
import { processInboundMessage } from "./processMessage";
import { getAutopilotMode, getEnabledSince } from "./settings";
import { isFeatureEnabled } from "../domain/featureFlags";
import { describeMailboxError } from "./imapError";
import { getRepository } from "../db";
import { getReportsPausedAt } from "./reportGuard";

const POLL_INTERVAL_MS = 2 * 60 * 1000;

export interface PollStatus {
  mailboxConfigured: boolean;
  lastPollAt: string | null;
  /** When the poller last began a pass, even one that did nothing because Autopilot is off. Goes stale only if the checker is stuck or dead. */
  lastTickAt: string | null;
  /** When this server process started, so a brand-new server is not reported as stalled. */
  startedAt: string;
  lastError: string | null;
  lastHandledCount: number;
  /** When the hourly cap last stopped report emails, or null. */
  reportsPausedAt: string | null;
}

const status: PollStatus = {
  mailboxConfigured: false,
  lastPollAt: null,
  lastTickAt: null,
  startedAt: new Date().toISOString(),
  lastError: null,
  lastHandledCount: 0,
  reportsPausedAt: null,
};
let running = false;

export function getPollStatus(): PollStatus {
  status.mailboxConfigured = imapConfigFromEnv() !== null;
  status.reportsPausedAt = getReportsPausedAt();
  return { ...status };
}

/**
 * One pass over the mailbox. Single-flight (a slow pass is never overlapped by
 * the next tick) and a complete no-op unless the feature flag is on AND the mode
 * is not "off", read fresh each time so changing a setting needs no redeploy.
 */
export async function pollOnce(source: InboxSource | null = defaultSource()): Promise<number> {
  if (running || !source) return 0;
  running = true;
  status.lastTickAt = new Date().toISOString();
  try {
    if (!(await isFeatureEnabled("autopilot")) || (await getAutopilotMode()) === "off") return 0;
    const sinceIso = await getEnabledSince();
    const since = sinceIso ? new Date(sinceIso) : null;
    const handled = await source.processUnread((m) => processInboundMessage(m).then(() => undefined), since);
    // Filing is housekeeping: a problem with it is shown on the Autopilot page but undoes nothing.
    let filingError: string | null = null;
    try {
      await source.fileHandled((id) => getRepository().getAutopilotMessageOutcome(id), since);
    } catch (err) {
      filingError = `emails were checked, but could not be moved into their labels. ${describeMailboxError(err)}`;
      console.error("Autopilot filing failed:", filingError);
    }
    status.lastPollAt = new Date().toISOString();
    status.lastError = filingError;
    status.lastHandledCount = handled;
    return handled;
  } catch (err) {
    status.lastPollAt = new Date().toISOString();
    status.lastError = describeMailboxError(err);
    console.error("Autopilot poll failed:", status.lastError);
    return 0;
  } finally {
    running = false;
  }
}

function defaultSource(): InboxSource | null {
  const config = imapConfigFromEnv();
  return config ? new ImapInboxSource(config) : null;
}

/** Starts the recurring poll. Safe to call when the mailbox is not configured: it just logs once and never polls. */
export function startAutopilotPoller(): { stop: () => void } | null {
  if (!imapConfigFromEnv()) {
    // eslint-disable-next-line no-console
    console.log("Autopilot mailbox not configured (AUTOPILOT_IMAP_USER / AUTOPILOT_IMAP_PASSWORD); the poller is not running.");
    return null;
  }
  const timer = setInterval(() => void pollOnce(), POLL_INTERVAL_MS);
  timer.unref();
  // eslint-disable-next-line no-console
  console.log("Autopilot poller started (checks every 2 minutes; does nothing until switched on in Settings > Autopilot).");
  return { stop: () => clearInterval(timer) };
}
