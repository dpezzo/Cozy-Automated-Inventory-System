// Pure helpers that keep the autopilot from answering its own mail. No imports on purpose: the mailbox reader
// and the tests load this without pulling in the database or the email client.

/** Header on every report the autopilot sends, so it can never mistake its own mail for a vendor's. */
export const AUTOPILOT_REPORT_HEADER = "X-Autopilot-Report";

/** True for an autopilot report subject, including a reply or forward of one ("Re: Autopilot: ...", "Fwd: Autopilot: ..."). */
export function isAutopilotReportSubject(subject: string | null | undefined): boolean {
  return /^\s*(?:(?:re|fwd?)\s*:\s*)*autopilot\s*:/i.test(subject ?? "");
}

/**
 * True for the quarterly "Volt Heat Price Comparison - <date>" and "Warm & Safe Price Comparison - <date>" emails. They are
 * reports for people, sent to the inventory address but never an inventory file, so autopilot leaves them alone.
 */
export function isPriceComparisonSubject(subject: string | null | undefined): boolean {
  return /\bprice\s+comparison\b/i.test(subject ?? "");
}

/** The most report emails sent in any rolling hour. A normal day is roughly ten, so this only ever bites on a runaway. */
export const MAX_REPORTS_PER_HOUR = 12;
const HOUR_MS = 60 * 60 * 1000;
let reportTimes: number[] = [];
let reportsPausedAt: string | null = null;

/** Records one report and says whether it may be sent. Once the hourly cap is hit, nothing more is sent until the hour clears. */
export function allowReport(now: number = Date.now()): boolean {
  reportTimes = reportTimes.filter((t) => now - t < HOUR_MS);
  if (reportTimes.length >= MAX_REPORTS_PER_HOUR) {
    if (!reportsPausedAt) reportsPausedAt = new Date(now).toISOString();
    return false;
  }
  reportTimes.push(now);
  reportsPausedAt = null;
  return true;
}

/** When the hourly cap last stopped reports, or null if reports are flowing. Shown on the Autopilot page. */
export function getReportsPausedAt(): string | null {
  return reportsPausedAt;
}

export function resetReportThrottle(): void {
  reportTimes = [];
  reportsPausedAt = null;
}
