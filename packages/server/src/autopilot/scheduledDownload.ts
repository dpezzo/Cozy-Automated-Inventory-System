import { getRepository, type AutopilotOutcome } from "../db";
import { downloadVendorFile, type Fetcher } from "../domain/vendorDownloadService";
import { isFeatureEnabled } from "../domain/featureFlags";
import { defaultProcessDeps, ensureAutopilotUser, findEarlierRun, reviewStoredFile, type ProcessDeps } from "./processMessage";
import type { AutopilotReportData } from "./report";
import { getAutopilotMode, getDownloadTime, listVendorAutopilotSettings, type VendorAutopilotSetting } from "./settings";

const TICK_MS = 2 * 60 * 1000;

export interface DownloadDeps extends ProcessDeps {
  fetcher: Fetcher;
}

export const defaultDownloadDeps: DownloadDeps = { ...defaultProcessDeps, fetcher: fetch };

const lastDayKey = (vendorKey: string) => `autopilot_vendor_download_last:${vendorKey}`;
let running = false;

/** Today's date (YYYY-MM-DD) and the time of day (HH:MM) in Eastern time, which is what the schedule is set in. */
function easternNow(now: Date): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return { day: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/** Downloads one vendor's file, reviews it, and records what happened (which also lists it on the Autopilot page). */
async function downloadAndReview(vendor: VendorAutopilotSetting, day: string, deps: DownloadDeps): Promise<void> {
  const repo = getRepository();
  const subject = `Scheduled download: ${vendor.vendorLabel}`;
  let outcome: AutopilotOutcome;
  let fileId: string | null = null;
  let runId: string | null = null;
  let details: Record<string, unknown> = {};
  let report: AutopilotReportData | null = null;
  const base = { vendorLabel: vendor.vendorLabel, sender: null, subject };

  try {
    const user = await ensureAutopilotUser();
    const result = await downloadVendorFile(vendor.vendorKey, user.id, false, deps.fetcher);
    fileId = result.file.id;
    const earlier = result.duplicateOf ? await findEarlierRun(result.file.id) : undefined;
    if (earlier) {
      // Unchanged since it was last run: nothing to do, and no email about it.
      outcome = "DUPLICATE";
      runId = earlier.id;
      details = { existingRunId: earlier.id };
    } else {
      const review = await reviewStoredFile(result, user.id, deps);
      outcome = review.outcome;
      runId = review.run.id;
      details = { brake: review.brake };
      report = {
        ...base,
        outcome,
        fileNames: [result.file.originalFilename],
        runId,
        notes: ["Downloaded on the daily schedule.", ...review.notes],
        brake: review.brake,
        mivaSite: review.mivaSite,
        trackedEmpty: review.trackedEmpty,
      };
    }
  } catch (err) {
    const text = err instanceof Error ? err.message : "Unknown error.";
    console.error(`Scheduled download for ${vendor.vendorKey} failed:`, text);
    outcome = "FAILED";
    details = { error: text };
    report = {
      ...base,
      outcome,
      fileNames: [],
      runId: null,
      notes: [`The scheduled download did not finish: ${text}`, "It will be tried again tomorrow. To get today's file, use Download from link on the home page."],
      brake: null,
      mivaSite: null,
    };
  }

  const stored = await repo.insertAutopilotMessage({
    messageId: `download:${vendor.vendorKey}:${day}`,
    sender: null,
    subject,
    outcome,
    vendorKey: vendor.vendorKey,
    fileId,
    runId,
    details,
  });
  if (stored === null) return;
  await repo.insertAuditLog({
    actorId: null,
    action: "AUTOPILOT_DOWNLOAD",
    entityType: "system",
    entityId: null,
    details: { outcome, vendorKey: vendor.vendorKey, runId },
  });
  if (report) await deps.report(report);
}

/**
 * Runs any scheduled download that is due: once per vendor per day, at the first
 * check at or after the set Eastern time. The day is marked before downloading,
 * so a failure or restart never repeats it. Returns how many vendors it handled.
 */
export async function runScheduledDownloads(now: Date = new Date(), deps: DownloadDeps = defaultDownloadDeps): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    if (!(await isFeatureEnabled("autopilot")) || (await getAutopilotMode()) === "off") return 0;
    const { day, time } = easternNow(now);
    if (time < (await getDownloadTime())) return 0;
    const repo = getRepository();
    let handled = 0;
    for (const vendor of await listVendorAutopilotSettings()) {
      if (!vendor.downloadScheduled || !vendor.hasDownloadLink) continue;
      if ((await repo.getAppSetting(lastDayKey(vendor.vendorKey))) === day) continue;
      await repo.setAppSetting(lastDayKey(vendor.vendorKey), day);
      await downloadAndReview(vendor, day, deps);
      handled++;
    }
    return handled;
  } catch (err) {
    console.error("Scheduled download check failed:", err instanceof Error ? err.message : err);
    return 0;
  } finally {
    running = false;
  }
}

/** Separate from the mailbox poller: downloads work whether or not a mailbox is configured. */
export function startDownloadScheduler(): { stop: () => void } {
  const timer = setInterval(() => void runScheduledDownloads(), TICK_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
