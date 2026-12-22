import { Router } from "express";
import multer from "multer";
import path from "node:path";
import { OAuth2Client } from "google-auth-library";
import { revokeStandingApproval } from "./domain/standingApprovalService";
import {
  verifyCredentials,
  requireAuth,
  requireAdmin,
  getLoginLockoutRemainingMs,
  recordFailedLogin,
  clearLoginAttempts,
} from "./auth";
import { getRepository, type RowFilter, type FileKind, type ClearDataScope } from "./db";
import { readStoredFile, readStoredFileText, storedFileExists } from "./storage/fileStorage";
import { uploadFile, uploadVendorFileAutoDetect } from "./domain/uploadService";
import {
  downloadVendorFile,
  listDownloadableVendors,
  listVendorDownloadLinks,
  setVendorDownloadLink,
} from "./domain/vendorDownloadService";
import { pullMivaSnapshotFromApi } from "./miva/mivaProducts";
import { isMivaApiConfigured } from "./miva/mivaApiClient";
import { parseMivaSnapshotCsv } from "./vendor/mivaCsv";
import type { GenericCsvColumnMapping } from "./vendor/genericCsvParser";
import {
  createRun,
  getRunSummary,
  approveAllClean,
  approveAllSingleWarning,
  setRowDecision,
  bulkDecision,
  getBatchableRows,
  listUntrackedBrandRows,
} from "./domain/runService";
import { generateBatch } from "./domain/batchService";
import { generateSkuChangeReview } from "./domain/skuChangeReviewService";
import { runLegacyComparison } from "./domain/legacyService";
import { generateVendorExceptionReport } from "./domain/vendorExceptionReportService";
import { buildNonDropshipReport } from "./domain/nonDropshipReport";
import {
  VENDOR_EXCEPTION_CATEGORIES,
  type VendorExceptionCategory,
  RELEASE_NOTES,
  type WarningCode,
  toMivaMpnUpdateRows,
  MIVA_MPN_UPDATE_HEADERS,
} from "@cozywinters/shared";
import { rowsToXlsx } from "./csv/writeXlsx";
import { runPostImportVerification } from "./domain/verificationService";
import { pushBatchToMiva, resolveMivaPushEnvironment } from "./miva/mivaApiPush";
import { uploadDevResetReferenceFile, resetDevSiteProducts } from "./miva/devReset";
import { listUsers, createUser, updateUser, deactivateUser } from "./domain/userService";
import { previewClearData, clearData } from "./domain/adminService";
import { getAutoPurgeStatus, setAutoPurgeSettings } from "./domain/autoPurge";
import { actorLabeler } from "./domain/actorLabel";
import { disableFeed, enableFeed, getFeedStatus, renderFeed, FeedUnavailableError } from "./domain/shopperApprovedFeed";
import { getPickerHistoryDays, setPickerHistoryDays, pickerHistoryCutoff } from "./domain/pickerHistory";
import {
  listVendorConfigs,
  listVendorConfigSummaries,
  listActiveVendorBrands,
  listVendorBrandGroups,
  createVendorConfig,
  updateVendorConfig,
  deactivateVendorConfig,
  listAvailablePluginFiles,
  reloadPlugins,
  type CreateVendorConfigRequest,
} from "./domain/vendorConfigService";
import {
  listCatalogViews,
  createCatalogView,
  updateCatalogView as updateCatalogViewForUser,
  deleteCatalogView as deleteCatalogViewForUser,
  setCatalogViewDefault,
  type CatalogViewActor,
} from "./domain/catalogViewService";
import { getFeatureFlags, setFeatureFlags, assertFeatureEnabled } from "./domain/featureFlags";
import { getDiscontinuedListPage, setDiscontinuedItemBroughtBack } from "./domain/discontinuedListService";
import { ValidationError, ForbiddenError, NotFoundError } from "./errors";
import {
  getAutopilotMode,
  setAutopilotMode,
  getHoldMinutes,
  setHoldMinutes,
  getBrakeLimits,
  setBrakeLimits,
  listVendorAutopilotSettings,
  setVendorAutopilot,
  getDownloadTime,
  setDownloadTime,
} from "./autopilot/settings";
import { getPollStatus } from "./autopilot/poller";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

export const router = Router();

function asyncHandler(fn: (req: import("express").Request, res: import("express").Response) => Promise<void>) {
  return (req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) => {
    fn(req, res).catch(next);
  };
}

// ---------- Auth ----------

function regenerateSession(req: import("express").Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

router.post(
  "/auth/login",
  asyncHandler(async (req, res) => {
    const { email, password } = req.body as { email?: string; password?: string };
    if (!email || !password) {
      res.status(400).json({ error: "INVALID_REQUEST", message: "Email and password are required." });
      return;
    }
    const lockoutRemainingMs = getLoginLockoutRemainingMs(email);
    if (lockoutRemainingMs !== null) {
      res.status(429).json({
        error: "TOO_MANY_ATTEMPTS",
        message: "Too many failed login attempts. Try again in a few minutes.",
      });
      return;
    }
    const user = await verifyCredentials(email, password);
    if (!user) {
      recordFailedLogin(email);
      res.status(401).json({ error: "INVALID_CREDENTIALS", message: "Incorrect email or password." });
      return;
    }
    clearLoginAttempts(email);
    // Regenerate the session on login so a session ID established before
    // authentication (e.g. one an attacker fixed via cookie injection) can
    // never become an authenticated session -- only a freshly-issued ID can.
    await regenerateSession(req);
    req.session.userId = user.id;
    req.session.email = user.email;
    req.session.role = user.role;
    res.json({ id: user.id, email: user.email, role: user.role });
  }),
);

router.post("/auth/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

router.get(
  "/auth/me",
  asyncHandler(async (req, res) => {
    if (!req.session.userId) {
      res.status(401).json({ error: "AUTHENTICATION_REQUIRED" });
      return;
    }
    // Read fresh so a Final approver change applies without signing out and back in.
    const user = await getRepository().findUserById(req.session.userId);
    res.json({ id: req.session.userId, email: req.session.email, role: req.session.role, isFinalApprover: user?.isFinalApprover ?? false });
  }),
);

router.get("/auth/config", (_req, res) => {
  res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || null });
});

router.post(
  "/auth/google",
  asyncHandler(async (req, res) => {
    const { credential } = req.body as { credential?: string };
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      res.status(400).json({ error: "GOOGLE_NOT_CONFIGURED", message: "Google sign-in is not configured." });
      return;
    }
    if (!credential) {
      res.status(400).json({ error: "INVALID_REQUEST", message: "credential is required." });
      return;
    }
    const client = new OAuth2Client(clientId);
    const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email) {
      res.status(401).json({ error: "INVALID_CREDENTIAL", message: "Could not verify Google credential." });
      return;
    }

    const repo = getRepository();
    let user = await repo.findUserByGoogleId(payload.sub);
    if (!user) {
      const byEmail = await repo.findUserByEmail(payload.email);
      if (byEmail) {
        // A password-only account can start using Google sign-in the first time it succeeds -- link it here.
        user = await repo.updateUser(byEmail.id, { googleId: payload.sub });
      }
    }
    if (!user) {
      res.status(403).json({
        error: "ACCOUNT_NOT_PROVISIONED",
        message: "Your Google account isn't set up yet -- ask an admin to add you.",
      });
      return;
    }
    if (!user.isActive) {
      res.status(401).json({ error: "INVALID_CREDENTIALS", message: "Incorrect email or password." });
      return;
    }

    await regenerateSession(req);
    req.session.userId = user.id;
    req.session.email = user.email;
    req.session.role = user.role;
    res.json({ id: user.id, email: user.email, role: user.role });
  }),
);

router.use(requireAuth);

// ---------- Data stats (every signed-in user, for the storage-growth alert) ----------

router.get(
  "/data-stats",
  asyncHandler(async (_req, res) => {
    res.json(await getRepository().getDataStats());
  }),
);

// ---------- Files ----------

router.get(
  "/files",
  asyncHandler(async (req, res) => {
    const kind = req.query.kind as FileKind | undefined;
    // recent=1: only the dropdown window (Settings > Clear Data > Dropdown history), not the latest-50 cap.
    const since = req.query.recent === "1" ? await pickerHistoryCutoff() : undefined;
    const files = await getRepository().listFiles(kind, since);
    const label = await actorLabeler();
    res.json(files.map((f) => ({ ...f, uploadedByLabel: label(f.uploadedBy) })));
  }),
);

router.post(
  "/files",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    const kind = req.body.kind as FileKind;
    const confirmDuplicate = req.body.confirmDuplicate === "true";
    if (!req.file) {
      res.status(400).json({ error: "FILE_REQUIRED", message: "No file was uploaded." });
      return;
    }
    const result = await uploadFile(req.file.buffer, req.file.originalname, kind, req.session.userId!, confirmDuplicate);
    res.status(result.duplicateOf && !confirmDuplicate ? 200 : 201).json({
      file: result.file,
      duplicateWarning: result.duplicateOf
        ? `An identical ${kind} file was already uploaded on ${result.duplicateOf.uploadedAt}. Resubmit with confirmDuplicate to store it again.`
        : null,
    });
  }),
);

router.post(
  "/files/vendor-auto-detect",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    const confirmDuplicate = req.body.confirmDuplicate === "true";
    if (!req.file) {
      res.status(400).json({ error: "FILE_REQUIRED", message: "No file was uploaded." });
      return;
    }
    const result = await uploadVendorFileAutoDetect(
      req.file.buffer,
      req.file.originalname,
      req.session.userId!,
      confirmDuplicate,
    );
    res.status(result.duplicateOf && !confirmDuplicate ? 200 : 201).json({
      file: result.file,
      detectedVendorLabel: result.detectedVendorLabel,
      discontinuedImport: result.discontinuedImport ?? null,
      duplicateWarning: result.duplicateOf
        ? `An identical file was already uploaded on ${result.duplicateOf.uploadedAt}. Resubmit with confirmDuplicate to store it again.`
        : null,
    });
  }),
);

router.get(
  "/miva/api-status",
  asyncHandler(async (_req, res) => {
    res.json({
      configured: await isMivaApiConfigured(),
      environment: await resolveMivaPushEnvironment(),
      activeSite: await getRepository().getMivaActiveSite(),
    });
  }),
);

router.put(
  "/admin/miva-active-site",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { site } = req.body as { site?: string };
    if (site !== "development" && site !== "live") {
      res.status(400).json({ error: "INVALID_REQUEST", message: 'site must be "development" or "live".' });
      return;
    }
    await getRepository().setMivaActiveSite(site);
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "MIVA_ACTIVE_SITE_CHANGED",
      entityType: "system",
      entityId: null,
      details: { site },
    });
    res.json({
      activeSite: site,
      configured: await isMivaApiConfigured(),
      environment: await resolveMivaPushEnvironment(),
    });
  }),
);

router.get(
  "/admin/report-settings",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({
      email: await getRepository().getReportRecipientEmail(),
      enabled: await getRepository().getReportEnabled(),
    });
  }),
);

router.put(
  "/admin/report-settings",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { email, enabled } = req.body as { email?: string; enabled?: boolean };
    if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: "INVALID_REQUEST", message: "email must be a valid email address." });
      return;
    }
    if (typeof enabled !== "boolean") {
      res.status(400).json({ error: "INVALID_REQUEST", message: "enabled must be a boolean." });
      return;
    }
    await getRepository().setReportRecipientEmail(email);
    await getRepository().setReportEnabled(enabled);
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "REPORT_SETTINGS_CHANGED",
      entityType: "system",
      entityId: null,
      details: { email, enabled },
    });
    res.json({ email, enabled });
  }),
);

// Deliberately NOT requireAdmin -- every signed-in user's browser needs this
// value to run its own idle-timeout countdown, not just admins.
router.get(
  "/session-config",
  asyncHandler(async (_req, res) => {
    res.json({ idleTimeoutMinutes: await getRepository().getIdleTimeoutMinutes() });
  }),
);

router.put(
  "/admin/session-config",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { idleTimeoutMinutes } = req.body as { idleTimeoutMinutes?: unknown };
    if (typeof idleTimeoutMinutes !== "number" || !Number.isFinite(idleTimeoutMinutes) || idleTimeoutMinutes < 5 || idleTimeoutMinutes > 480) {
      res.status(400).json({ error: "INVALID_REQUEST", message: "idleTimeoutMinutes must be a number between 5 and 480." });
      return;
    }
    await getRepository().setIdleTimeoutMinutes(idleTimeoutMinutes);
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "IDLE_TIMEOUT_CHANGED",
      entityType: "system",
      entityId: null,
      details: { idleTimeoutMinutes },
    });
    res.json({ idleTimeoutMinutes });
  }),
);

router.post(
  "/miva/pull-snapshot",
  asyncHandler(async (req, res) => {
    const result = await pullMivaSnapshotFromApi(req.session.userId!);
    res.status(result.duplicateOf ? 200 : 201).json({
      file: result.file,
      duplicateWarning: result.duplicateOf
        ? `An identical Miva snapshot was already stored on ${result.duplicateOf.uploadedAt}.`
        : null,
    });
  }),
);

// ---------- Dev site reset (admin only -- see devReset.ts) ----------

router.get(
  "/admin/dev-reset/reference",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const fileId = await getRepository().getDevResetReferenceFileId();
    const file = fileId ? await getRepository().findFileById(fileId) : null;
    res.json({ file });
  }),
);

router.post(
  "/admin/dev-reset/reference",
  requireAdmin,
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: "FILE_REQUIRED", message: "No file was uploaded." });
      return;
    }
    const result = await uploadDevResetReferenceFile(req.file.buffer, req.file.originalname, req.session.userId!);
    res.status(201).json(result);
  }),
);

router.post(
  "/admin/dev-reset",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await resetDevSiteProducts(req.session.userId!);
    res.json(result);
  }),
);

router.get(
  "/files/:id/catalog-rows",
  asyncHandler(async (req, res) => {
    const file = await getRepository().findFileById(req.params.id!);
    if (!file) throw new NotFoundError("File not found.");
    if (file.kind !== "miva_snapshot" && file.kind !== "post_import_snapshot") {
      throw new ValidationError("UNSUPPORTED_KIND", "Only Miva snapshot files can be browsed as a catalog.");
    }
    if (!storedFileExists(file.storagePath)) {
      throw new NotFoundError("This file's content is no longer available in storage (it may predate a server restart).");
    }
    const { rows } = parseMivaSnapshotCsv(readStoredFileText(file.storagePath));
    res.json(rows);
  }),
);

// Cale's "what is in Miva that the hub does not manage" workbook: Active and Inactive tabs plus a Notes tab.
router.get(
  "/files/:id/non-dropship-report",
  asyncHandler(async (req, res) => {
    const file = await getRepository().findFileById(req.params.id!);
    if (!file) throw new NotFoundError("File not found.");
    if (file.kind !== "miva_snapshot" && file.kind !== "post_import_snapshot") {
      throw new ValidationError("UNSUPPORTED_KIND", "Only Miva snapshot files can be turned into this report.");
    }
    if (!storedFileExists(file.storagePath)) {
      throw new NotFoundError("This file's content is no longer available in storage (it may predate a server restart).");
    }
    const { rows } = parseMivaSnapshotCsv(readStoredFileText(file.storagePath));
    const baseName = path.basename(file.originalFilename).replace(/\.[^.]+$/, "");
    const { xlsx } = await buildNonDropshipReport(rows, await listVendorBrandGroups(), baseName);
    res.setHeader("Content-Disposition", `attachment; filename="non-dropship-products-${baseName.replace(/[^A-Za-z0-9._-]/g, "_")}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(xlsx);
  }),
);

router.get(
  "/files/:id/download",
  asyncHandler(async (req, res) => {
    const file = await getRepository().findFileById(req.params.id!);
    if (!file) throw new NotFoundError("File not found.");
    if (!storedFileExists(file.storagePath)) {
      throw new NotFoundError("This file's content is no longer available in storage (it may predate a server restart).");
    }
    const buffer = readStoredFile(file.storagePath);
    res.setHeader("Content-Disposition", `attachment; filename="${path.basename(file.originalFilename)}"`);
    res.setHeader("Content-Type", "application/octet-stream");
    res.send(buffer);
  }),
);

// ---------- Runs ----------

router.get(
  "/runs",
  asyncHandler(async (_req, res) => {
    const label = await actorLabeler();
    res.json((await getRepository().listRuns()).map((r) => ({ ...r, createdByLabel: label(r.createdBy) })));
  }),
);

export interface ParsedRunDate {
  year: number;
  month: number;
  day: number;
}

/**
 * An explicit runDate is an unambiguous calendar date (YYYY-MM-DD) chosen by
 * the caller -- its Y/M/D digits are parsed directly rather than round-tripped
 * through a UTC Date and reprojected to America/New_York, which shifted the
 * effective date back by a day (NY is UTC-4/-5, so UTC midnight lands on the
 * previous NY calendar day). Only the no-argument ("today") default needs an
 * actual timezone conversion, since "today" depends on the current instant.
 */
export function resolveRunDate(runDate: string | undefined, now: Date = new Date()): ParsedRunDate {
  if (runDate) {
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(runDate);
    if (!isoMatch) {
      throw new ValidationError("INVALID_REQUEST", "runDate must be in YYYY-MM-DD format.");
    }
    return { year: Number(isoMatch[1]), month: Number(isoMatch[2]), day: Number(isoMatch[3]) };
  }
  const nyParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => Number(nyParts.find((p) => p.type === t)!.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

router.post(
  "/runs",
  asyncHandler(async (req, res) => {
    const { vendorFileId, mivaFileId, runDate, confirmDuplicate } = req.body as {
      vendorFileId?: string;
      mivaFileId?: string;
      runDate?: string; // YYYY-MM-DD, defaults to today in America/New_York
      confirmDuplicate?: boolean;
    };
    if (!vendorFileId || !mivaFileId) {
      res.status(400).json({ error: "INVALID_REQUEST", message: "vendorFileId and mivaFileId are required." });
      return;
    }
    const parsedRunDate = resolveRunDate(runDate);

    const run = await createRun({
      vendorFileId,
      mivaFileId,
      runDate: parsedRunDate,
      createdBy: req.session.userId!,
      confirmDuplicate: confirmDuplicate === true,
    });
    res.status(201).json(run);
  }),
);

router.get(
  "/runs/:id",
  asyncHandler(async (req, res) => {
    const run = await getRepository().findRunById(req.params.id!);
    if (!run) throw new NotFoundError("Run not found.");
    const summary = run.status === "ready" ? await getRunSummary(run.id) : null;
    res.json({ run: { ...run, createdByLabel: (await actorLabeler())(run.createdBy) }, summary });
  }),
);

router.get(
  "/runs/:id/rows",
  asyncHandler(async (req, res) => {
    const filter: RowFilter = {};
    if (req.query.reviewClass) filter.reviewClass = String(req.query.reviewClass).split(",");
    if (req.query.decisionStatus) filter.decisionStatus = String(req.query.decisionStatus).split(",");
    if (req.query.matchOutcome) filter.matchOutcome = String(req.query.matchOutcome).split(",");
    if (req.query.changed !== undefined) filter.changed = req.query.changed === "true";
    if (req.query.search) filter.search = String(req.query.search);
    const rows = await getRepository().listRunRows(req.params.id!, filter);
    if (req.query.includeAllBrand === "true") {
      const untracked = await listUntrackedBrandRows(req.params.id!, filter);
      res.json([...rows, ...untracked]);
      return;
    }
    res.json(rows);
  }),
);

router.post(
  "/runs/:id/decisions/approve-all-clean",
  asyncHandler(async (req, res) => {
    const count = await approveAllClean(req.params.id!, req.session.userId!);
    res.json({ approved: count });
  }),
);

router.post(
  "/runs/:id/decisions/approve-all-warning",
  asyncHandler(async (req, res) => {
    const { warningCode } = req.body as { warningCode: WarningCode };
    const count = await approveAllSingleWarning(req.params.id!, warningCode, req.session.userId!);
    res.json({ approved: count });
  }),
);

router.post(
  "/runs/:id/decisions/bulk",
  asyncHandler(async (req, res) => {
    const { rowIds, decision } = req.body as { rowIds: string[]; decision: "APPROVED" | "REJECTED" };
    const result = await bulkDecision(req.params.id!, rowIds, decision, req.session.userId!);
    res.json(result);
  }),
);

router.post(
  "/runs/:id/decisions/:rowId",
  asyncHandler(async (req, res) => {
    const { decision, rememberForFutureRuns } = req.body as {
      decision: "APPROVED" | "APPROVED_WARNING_ACK" | "REJECTED" | "PENDING";
      rememberForFutureRuns?: boolean;
    };
    await setRowDecision(req.params.id!, req.params.rowId!, decision, req.session.userId!, rememberForFutureRuns === true);
    res.json({ ok: true });
  }),
);

// ---------- Standing approvals (warnings approved "for future runs") ----------

// Every signed-in user can see them (Run Review labels auto-approved rows); only admins revoke.
router.get(
  "/standing-approvals",
  asyncHandler(async (_req, res) => {
    res.json(await getRepository().listStandingApprovals());
  }),
);

router.delete(
  "/standing-approvals/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await revokeStandingApproval(req.params.id!, req.session.userId!));
  }),
);

router.get(
  "/runs/:id/batchable-count",
  asyncHandler(async (req, res) => {
    const rows = await getBatchableRows(req.params.id!);
    res.json({ count: rows.length });
  }),
);

router.post(
  "/runs/:id/batches",
  asyncHandler(async (req, res) => {
    const batch = await generateBatch(req.params.id!, req.session.userId!);
    res.status(201).json(batch);
  }),
);

router.get(
  "/runs/:id/batches",
  asyncHandler(async (req, res) => {
    res.json(await getRepository().listBatchesForRun(req.params.id!));
  }),
);

router.post(
  "/runs/:id/legacy-comparison",
  asyncHandler(async (req, res) => {
    const { legacyFileId } = req.body as { legacyFileId: string };
    const comparisonId = await runLegacyComparison(req.params.id!, legacyFileId, req.session.userId!);
    const rows = await getRepository().getLegacyComparisonRows(comparisonId);
    res.status(201).json({ comparisonId, rows });
  }),
);

router.get(
  "/runs/:id/legacy-comparisons",
  asyncHandler(async (req, res) => {
    res.json(await getRepository().listLegacyComparisonsForRun(req.params.id!));
  }),
);

// Same UPC, different SKU: every product whose Miva MPN should be checked, as an Excel file.
// Read-only; nothing is stored.
router.get(
  "/runs/:id/miva-mpn-updates",
  asyncHandler(async (req, res) => {
    const views = await getRepository().listRunRows(req.params.id!);
    const rows = toMivaMpnUpdateRows(views.map((v) => v.row));
    const xlsx = await rowsToXlsx(rows, MIVA_MPN_UPDATE_HEADERS, { sheetName: "Miva MPN updates", numericColumns: ["MATCHED_SKU_QTY"] });
    res.setHeader("Content-Disposition", `attachment; filename="miva-mpn-updates-run-${req.params.id!.slice(0, 8)}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(xlsx);
  }),
);

router.post(
  "/runs/:id/vendor-exception-report",
  asyncHandler(async (req, res) => {
    const { categories, format, includeAll } = req.body as { categories?: string[]; format?: string; includeAll?: boolean };
    const validKeys = new Set(Object.keys(VENDOR_EXCEPTION_CATEGORIES));
    const selected = (categories ?? []).filter((c): c is VendorExceptionCategory => validKeys.has(c));
    if ((categories ?? []).some((c) => !validKeys.has(c))) {
      res.status(400).json({ error: "INVALID_REQUEST", message: "One or more categories are not recognized." });
      return;
    }
    if (format !== undefined && format !== "csv" && format !== "xlsx") {
      res.status(400).json({ error: "INVALID_REQUEST", message: "format must be 'csv' or 'xlsx'." });
      return;
    }
    const file = await generateVendorExceptionReport(req.params.id!, req.session.userId!, selected, format, includeAll === true);
    res.status(201).json(file);
  }),
);

// ---------- Olliix SKU change review (read-only export) ----------

router.post(
  "/olliix/sku-change-review",
  requireAdmin,
  upload.fields([
    { name: "runningChange", maxCount: 1 },
    { name: "dealerInventory", maxCount: 1 },
    { name: "discontinued", maxCount: 1 },
  ]),
  asyncHandler(async (req, res) => {
    const f = req.files as Record<string, Express.Multer.File[]> | undefined;
    const runningChange = f?.runningChange?.[0];
    const dealerInventory = f?.dealerInventory?.[0];
    const discontinued = f?.discontinued?.[0];
    if (!runningChange || !dealerInventory || !discontinued) {
      res.status(400).json({
        error: "FILE_REQUIRED",
        message: "Upload all three files: runningChange, dealerInventory and discontinued.",
      });
      return;
    }
    const result = await generateSkuChangeReview({
      runningChange: runningChange.buffer,
      dealerInventory: dealerInventory.buffer,
      discontinued: discontinued.buffer,
    });
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "SKU_CHANGE_REVIEW_GENERATED",
      entityType: "file",
      entityId: result.mivaSnapshotFileId,
      details: result.counts,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Disposition", `attachment; filename="olliix-sku-change-review-${stamp}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(result.xlsx);
  }),
);

// ---------- Batches ----------

router.get(
  "/batches",
  asyncHandler(async (_req, res) => {
    const label = await actorLabeler();
    res.json((await getRepository().listAllBatches()).map((b) => ({ ...b, createdByLabel: label(b.createdBy) })));
  }),
);

router.get(
  "/batches/:id",
  asyncHandler(async (req, res) => {
    const batch = await getRepository().findBatchById(req.params.id!);
    if (!batch) throw new NotFoundError("Batch not found.");
    res.json({ ...batch, createdByLabel: (await actorLabeler())(batch.createdBy) });
  }),
);

router.post(
  "/batches/:id/push-to-miva",
  asyncHandler(async (req, res) => {
    const { confirmProduction, target } = req.body as { confirmProduction?: boolean; target?: "update" | "rollback" };
    if (target !== undefined && target !== "update" && target !== "rollback") {
      res.status(400).json({ error: "INVALID_REQUEST", message: "target must be 'update' or 'rollback'." });
      return;
    }
    const result = await pushBatchToMiva(req.params.id!, req.session.userId!, confirmProduction === true, target);
    res.status(201).json(result);
  }),
);

router.post(
  "/batches/:id/import-outcome",
  asyncHandler(async (req, res) => {
    const { status } = req.body as { status: string };
    await getRepository().updateBatchImportStatus(req.params.id!, status);
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "BATCH_IMPORT_OUTCOME_RECORDED",
      entityType: "batch",
      entityId: req.params.id!,
      details: { status },
    });
    res.json({ ok: true });
  }),
);

router.post(
  "/batches/:id/post-import-verification",
  asyncHandler(async (req, res) => {
    const { postImportFileId } = req.body as { postImportFileId: string };
    const verificationId = await runPostImportVerification(req.params.id!, postImportFileId, req.session.userId!);
    const rows = await getRepository().getPostImportVerificationRows(verificationId);
    res.status(201).json({ verificationId, rows });
  }),
);

router.get(
  "/batches/:id/post-import-verifications",
  asyncHandler(async (req, res) => {
    res.json(await getRepository().listPostImportVerificationsForBatch(req.params.id!));
  }),
);

// ---------- Audit log (admin only) ----------

router.get(
  "/audit-log",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    res.json(await getRepository().listAuditLog(limit));
  }),
);

// ---------- Admin: clear data (admin only) ----------

function parseClearDataScope(body: unknown): ClearDataScope {
  const b = (body as { scope?: unknown } | undefined)?.scope as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object") {
    throw new ValidationError("INVALID_REQUEST", "scope is required.");
  }
  const runHistory = Boolean(b.runHistory);
  const catalog = Boolean(b.catalog);
  const activityLog = Boolean(b.activityLog);
  if (!runHistory && !catalog && !activityLog) {
    throw new ValidationError("INVALID_REQUEST", "At least one scope category must be selected.");
  }
  let runHistoryBeforeDate: string | null = null;
  if (runHistory && b.runHistoryBeforeDate !== undefined && b.runHistoryBeforeDate !== null) {
    if (typeof b.runHistoryBeforeDate !== "string" || Number.isNaN(Date.parse(b.runHistoryBeforeDate))) {
      throw new ValidationError(
        "INVALID_REQUEST",
        "runHistoryBeforeDate must be an ISO date string, or omitted to clear every run.",
      );
    }
    runHistoryBeforeDate = b.runHistoryBeforeDate;
  }
  return { runHistory, runHistoryBeforeDate, catalog, activityLog };
}

router.post(
  "/admin/clear-data/preview",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const scope = parseClearDataScope(req.body);
    res.json(await previewClearData(scope));
  }),
);

router.post(
  "/admin/clear-data",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const scope = parseClearDataScope(req.body);
    // A second, server-side gate behind the client's type-to-confirm UI --
    // this route is destructive and irreversible, so it should never fire
    // without an explicit, deliberate confirmation flag in the request body.
    if ((req.body as { confirm?: unknown } | undefined)?.confirm !== true) {
      res.status(400).json({ error: "CONFIRMATION_REQUIRED", message: "confirm must be true to clear data." });
      return;
    }
    const result = await clearData(scope, req.session.userId!);
    res.json(result);
  }),
);

router.put(
  "/admin/data-size-alert-thresholds",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { reconciliationRows, totalFileBytes } = req.body as { reconciliationRows?: unknown; totalFileBytes?: unknown };
    if (
      typeof reconciliationRows !== "number" ||
      !Number.isFinite(reconciliationRows) ||
      reconciliationRows <= 0 ||
      typeof totalFileBytes !== "number" ||
      !Number.isFinite(totalFileBytes) ||
      totalFileBytes <= 0
    ) {
      res
        .status(400)
        .json({ error: "INVALID_REQUEST", message: "reconciliationRows and totalFileBytes must both be positive numbers." });
      return;
    }
    await getRepository().setDataSizeAlertThresholds({ reconciliationRows, totalFileBytes });
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "DATA_SIZE_ALERT_THRESHOLDS_UPDATED",
      entityType: "system",
      entityId: null,
      details: { reconciliationRows, totalFileBytes },
    });
    res.json(await getRepository().getDataStats());
  }),
);

router.delete(
  "/admin/data-size-alert-thresholds",
  requireAdmin,
  asyncHandler(async (req, res) => {
    await getRepository().resetDataSizeAlertThresholds();
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "DATA_SIZE_ALERT_THRESHOLDS_RESET",
      entityType: "system",
      entityId: null,
    });
    res.json(await getRepository().getDataStats());
  }),
);

// ---------- Admin: automatic clean-up of old data (admin only) ----------

router.get(
  "/admin/auto-purge",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await getAutoPurgeStatus());
  }),
);

router.put(
  "/admin/auto-purge",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const settings = await setAutoPurgeSettings(req.body);
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "AUTO_PURGE_SETTINGS_UPDATED",
      entityType: "system",
      entityId: null,
      details: { ...settings },
    });
    res.json(await getAutoPurgeStatus());
  }),
);

router.get(
  "/admin/picker-history",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ days: await getPickerHistoryDays() });
  }),
);

router.put(
  "/admin/picker-history",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const days = await setPickerHistoryDays(req.body);
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "PICKER_HISTORY_UPDATED",
      entityType: "system",
      entityId: null,
      details: { days },
    });
    res.json({ days });
  }),
);

// ---------- Shopper Approved product feed (admin only; the public link itself is served in index.ts) ----------

router.get(
  "/admin/shopper-approved-feed",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await getFeedStatus());
  }),
);

for (const [route, action, regenerate] of [
  ["enable", "SHOPPER_APPROVED_FEED_ENABLED", false],
  ["regenerate", "SHOPPER_APPROVED_FEED_LINK_REPLACED", true],
] as const) {
  router.post(
    `/admin/shopper-approved-feed/${route}`,
    requireAdmin,
    asyncHandler(async (req, res) => {
      await enableFeed(regenerate);
      await getRepository().insertAuditLog({ actorId: req.session.userId!, action, entityType: "system", entityId: null, details: {} });
      res.json(await getFeedStatus());
    }),
  );
}

router.post(
  "/admin/shopper-approved-feed/disable",
  requireAdmin,
  asyncHandler(async (req, res) => {
    await disableFeed();
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "SHOPPER_APPROVED_FEED_DISABLED",
      entityType: "system",
      entityId: null,
      details: {},
    });
    res.json(await getFeedStatus());
  }),
);

/** The exact file Shopper Approved would read, for checking before the link is given to them. */
router.get(
  "/admin/shopper-approved-feed/preview.csv",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    try {
      const feed = await renderFeed();
      res.set("Content-Disposition", "attachment; filename=\"shopper-approved-feed-preview.csv\"");
      res.type("text/csv").send(feed.csv);
    } catch (err) {
      if (err instanceof FeedUnavailableError) {
        res.status(503).json({ error: "FEED_UNAVAILABLE", message: err.message });
        return;
      }
      throw err;
    }
  }),
);

// ---------- Users (admin only) ----------

router.get(
  "/users",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await listUsers());
  }),
);

router.post(
  "/users",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { email, role, displayName, password } = req.body as {
      email?: string;
      role?: "admin" | "member";
      displayName?: string;
      password?: string;
    };
    if (!email || !role) {
      res.status(400).json({ error: "INVALID_REQUEST", message: "email and role are required." });
      return;
    }
    const user = await createUser({ email, role, displayName, password }, req.session.userId!);
    res.status(201).json(user);
  }),
);

router.patch(
  "/users/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { email, role, isActive, displayName, password, isFinalApprover } = req.body as {
      email?: string;
      role?: "admin" | "member";
      isActive?: boolean;
      displayName?: string | null;
      password?: string;
      isFinalApprover?: boolean;
    };
    const user = await updateUser(req.params.id!, { email, role, isActive, displayName, password, isFinalApprover }, req.session.userId!);
    res.json(user);
  }),
);

router.delete(
  "/users/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    await deactivateUser(req.params.id!, req.session.userId!);
    res.json({ ok: true });
  }),
);

// ---------- Release notes ----------

// Not admin-gated -- short, plain-language entries meant for every user, shown on Settings.
router.get(
  "/release-notes",
  asyncHandler(async (_req, res) => {
    res.json(RELEASE_NOTES);
  }),
);

// ---------- Vendors ----------

// Deliberately NOT requireAdmin: every signed-in user needs this to label
// vendor files and build the upload/run-selection UI on the Home page. It
// exposes only vendorKey/vendorLabel/fileShape/isActive -- never the
// tunables (threshold, brand allowlist, match strategy) that only the full
// admin-only routes below expose.
router.get(
  "/vendors/summary",
  asyncHandler(async (_req, res) => {
    res.json(await listVendorConfigSummaries());
  }),
);

router.get(
  "/vendors",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await listVendorConfigs());
  }),
);

// ---------- Discontinued list (Olliix; see discontinuedListService.ts) ----------

// Every signed-in user can see the list; only an admin can bring an item back,
// since that changes what future runs propose.
router.get(
  "/discontinued-items",
  asyncHandler(async (req, res) => {
    const vendor = typeof req.query.vendor === "string" ? req.query.vendor : undefined;
    res.json(await getDiscontinuedListPage(vendor));
  }),
);

router.put(
  "/discontinued-items/:vendorKey/:upc/brought-back",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const broughtBack = (req.body as { broughtBack?: unknown }).broughtBack;
    if (typeof broughtBack !== "boolean") {
      throw new ValidationError("INVALID_REQUEST", "broughtBack must be true or false.");
    }
    res.json(await setDiscontinuedItemBroughtBack(req.params.upc!, broughtBack, req.session.userId!, req.params.vendorKey!));
  }),
);

// ---------- Vendor download links (see vendorDownloadService.ts) ----------

// Deliberately NOT requireAdmin: the Home page shows a download button per
// vendor. Returns only key + label of vendors that have a link, never the
// link itself (it usually carries the vendor's access key).
router.get(
  "/vendors/downloadable",
  asyncHandler(async (_req, res) => {
    res.json(await listDownloadableVendors());
  }),
);

// The links themselves: admin only.
router.get(
  "/vendors/download-links",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await listVendorDownloadLinks());
  }),
);

router.put(
  "/vendors/:key/download-link",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const url = await setVendorDownloadLink(req.params.key!, (req.body as { url?: unknown }).url ?? null, req.session.userId!);
    res.json({ url });
  }),
);

// Any signed-in user may trigger a download (same as uploading a file); the
// server fetches the saved link, so the link never reaches the browser.
router.post(
  "/vendors/:key/download",
  asyncHandler(async (req, res) => {
    const confirmDuplicate = (req.body as { confirmDuplicate?: unknown }).confirmDuplicate === true;
    const result = await downloadVendorFile(req.params.key!, req.session.userId!, confirmDuplicate);
    const unchanged = Boolean(result.duplicateOf) && !confirmDuplicate;
    res.status(unchanged ? 200 : 201).json({
      file: result.file,
      detectedVendorLabel: result.detectedVendorLabel,
      unchangedSince: unchanged ? result.duplicateOf!.uploadedAt : null,
    });
  }),
);

// Deliberately NOT requireAdmin, same reasoning as /vendors/summary above --
// exposes only the merged brand-name strings, never a vendor's other tunables.
// Used by the Miva Catalog page to default to "our vendors' brands only."
router.get(
  "/vendors/active-brands",
  asyncHandler(async (_req, res) => {
    res.json(await listActiveVendorBrands());
  }),
);

// Same non-admin exposure as /vendors/active-brands: vendor label plus brand names only. Feeds the Catalog's Vendor column.
router.get(
  "/vendors/brand-groups",
  asyncHandler(async (_req, res) => {
    res.json(await listVendorBrandGroups());
  }),
);

router.get(
  "/vendors/available-plugin-files",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await listAvailablePluginFiles());
  }),
);

router.post(
  "/vendors/reload-plugins",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    reloadPlugins();
    res.json({ ok: true });
  }),
);

router.post(
  "/vendors",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body as {
      vendorKey?: string;
      vendorLabel?: string;
      inStockThreshold?: number;
      timezone?: string;
      brandAllowlist?: string[];
      matchStrategy?: "upc-to-gtin" | "sku-to-mpn";
      fileShape?: "simple_csv" | "plugin";
      columnMapping?: GenericCsvColumnMapping;
pluginFilename?: string;
    };
    const { vendorKey, vendorLabel, inStockThreshold, timezone, brandAllowlist, matchStrategy, fileShape } = body;
    if (!vendorKey || !vendorLabel || !inStockThreshold || !timezone || !brandAllowlist || !matchStrategy || !fileShape) {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: "vendorKey, vendorLabel, inStockThreshold, timezone, brandAllowlist, matchStrategy, and fileShape are required.",
      });
      return;
    }
    if (fileShape !== "simple_csv" && fileShape !== "plugin") {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: "fileShape must be 'simple_csv' or 'plugin' -- 'custom' vendors cannot be created via the API.",
      });
      return;
    }
    const common = { vendorKey, vendorLabel, inStockThreshold, timezone, brandAllowlist, matchStrategy };
    const request: CreateVendorConfigRequest =
      fileShape === "simple_csv"
        ? { ...common, fileShape: "simple_csv", columnMapping: body.columnMapping! }
        : { ...common, fileShape: "plugin", pluginFilename: body.pluginFilename! };
    const vendor = await createVendorConfig(request, req.session.userId!);
    res.status(201).json(vendor);
  }),
);

router.patch(
  "/vendors/:key",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { vendorLabel, inStockThreshold, timezone, brandAllowlist, matchStrategy, columnMapping, discontinuedThreshold, activeParserVersion, updateAllOnSharedKey } = req.body as {
      vendorLabel?: string;
      updateAllOnSharedKey?: boolean;
      activeParserVersion?: string | null;
      inStockThreshold?: number;
      discontinuedThreshold?: number | null;
      timezone?: string;
      brandAllowlist?: string[];
      matchStrategy?: "upc-to-gtin" | "sku-to-mpn";
      columnMapping?: GenericCsvColumnMapping;
    };
    const vendor = await updateVendorConfig(
      req.params.key!,
      { vendorLabel, inStockThreshold, timezone, brandAllowlist, matchStrategy, columnMapping, discontinuedThreshold, activeParserVersion, updateAllOnSharedKey },
      req.session.userId!,
    );
    res.json(vendor);
  }),
);

router.delete(
  "/vendors/:key",
  requireAdmin,
  asyncHandler(async (req, res) => {
    await deactivateVendorConfig(req.params.key!, req.session.userId!);
    res.json({ ok: true });
  }),
);

// ---------- Catalog views ----------
// Saved column/filter/sort setups for the Catalog page. Any signed-in user can
// save their own and share them; the service decides who may change what.

function catalogViewActor(req: import("express").Request): CatalogViewActor {
  return { userId: req.session.userId!, role: req.session.role === "admin" ? "admin" : "member" };
}

// Every signed-in user's browser needs this to know whether to show a switchable feature; only admins can change it.
router.get(
  "/features",
  asyncHandler(async (_req, res) => {
    res.json(await getFeatureFlags());
  }),
);

router.put(
  "/admin/features",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { changed, flags } = await setFeatureFlags(req.body);
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "FEATURES_CHANGED",
      entityType: "system",
      entityId: null,
      details: { changed },
    });
    res.json(flags);
  }),
);

// ---------- Email autopilot (admin only; see src/autopilot) ----------

async function autopilotSnapshot() {
  const repo = getRepository();
  return {
    featureEnabled: (await getFeatureFlags()).autopilot,
    mode: await getAutopilotMode(),
    holdMinutes: await getHoldMinutes(),
    downloadTime: await getDownloadTime(),
    brakeLimits: await getBrakeLimits(),
    vendors: await listVendorAutopilotSettings(),
    poller: getPollStatus(),
    recent: await repo.listAutopilotMessages(50),
  };
}

router.get(
  "/admin/autopilot",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await autopilotSnapshot());
  }),
);

router.put(
  "/admin/autopilot",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as { mode?: unknown; holdMinutes?: unknown; brakeLimits?: unknown; vendors?: unknown; downloadTime?: unknown };
    const changed: Record<string, unknown> = {};
    if (body.mode !== undefined) changed.mode = await setAutopilotMode(body.mode);
    if (body.holdMinutes !== undefined) changed.holdMinutes = await setHoldMinutes(body.holdMinutes);
    if (body.downloadTime !== undefined) changed.downloadTime = await setDownloadTime(body.downloadTime);
    if (body.brakeLimits !== undefined) changed.brakeLimits = await setBrakeLimits(body.brakeLimits);
    if (body.vendors !== undefined) {
      if (typeof body.vendors !== "object" || body.vendors === null || Array.isArray(body.vendors)) {
        throw new ValidationError("INVALID_AUTOPILOT_SETTINGS", "vendors must be an object keyed by vendor key.");
      }
      const vendorChanges: Record<string, unknown> = {};
      for (const [vendorKey, patch] of Object.entries(body.vendors as Record<string, { enabled?: unknown; approvedSenders?: unknown; downloadScheduled?: unknown }>)) {
        await setVendorAutopilot(vendorKey, patch ?? {});
        vendorChanges[vendorKey] = patch;
      }
      changed.vendors = vendorChanges;
    }
    await getRepository().insertAuditLog({
      actorId: req.session.userId!,
      action: "AUTOPILOT_SETTINGS_CHANGED",
      entityType: "system",
      entityId: null,
      details: { changed },
    });
    res.json(await autopilotSnapshot());
  }),
);

// While the feature is off, none of its routes respond, so the data can't be reached or changed behind the UI.
router.use("/catalog-views", (_req, _res, next) => {
  assertFeatureEnabled("catalogViews").then(() => next(), next);
});

router.get(
  "/catalog-views",
  asyncHandler(async (req, res) => {
    res.json(await listCatalogViews(catalogViewActor(req)));
  }),
);

router.post(
  "/catalog-views",
  asyncHandler(async (req, res) => {
    const { name, isShared, config } = req.body as { name?: unknown; isShared?: unknown; config?: unknown };
    res.status(201).json(await createCatalogView(catalogViewActor(req), { name, isShared, config }));
  }),
);

// Registered before "/catalog-views/:id" so "default" is never read as a view id.
router.put(
  "/catalog-views/default",
  asyncHandler(async (req, res) => {
    const { scope, viewId } = req.body as { scope?: unknown; viewId?: unknown };
    await setCatalogViewDefault(catalogViewActor(req), scope, viewId === undefined ? null : viewId);
    res.json({ ok: true });
  }),
);

router.patch(
  "/catalog-views/:id",
  asyncHandler(async (req, res) => {
    const { name, isShared, config } = req.body as { name?: unknown; isShared?: unknown; config?: unknown };
    res.json(await updateCatalogViewForUser(catalogViewActor(req), req.params.id!, { name, isShared, config }));
  }),
);

router.delete(
  "/catalog-views/:id",
  asyncHandler(async (req, res) => {
    await deleteCatalogViewForUser(catalogViewActor(req), req.params.id!);
    res.json({ ok: true });
  }),
);

// ---------- Error handling ----------

/**
 * Errors the HTTP layer itself raises before any of our code runs (a request body that is too large or isn't valid JSON) carry their own
 * 4xx status. Reporting those as a generic 500 hid what was wrong, so they keep their status with a safe, fixed message.
 */
function requestParsingStatus(err: unknown): 400 | 413 | null {
  if (typeof err !== "object" || err === null) return null;
  const { status, type } = err as { status?: unknown; type?: unknown };
  if (type === "entity.too.large" || status === 413) return 413;
  if (type === "entity.parse.failed" || type === "encoding.unsupported" || type === "charset.unsupported") return 400;
  return null;
}

/** The database driver's own details (Postgres sets code, column, constraint), which say far more than the generic message. Never includes row values. */
function databaseErrorSummary(err: unknown): string {
  if (typeof err !== "object" || err === null) return "";
  const { code, column, table, constraint, detail } = err as Record<string, unknown>;
  const parts = Object.entries({ code, table, column, constraint, detail })
    .filter(([, v]) => typeof v === "string" && v !== "")
    .map(([k, v]) => `${k}=${String(v)}`);
  return parts.length > 0 ? ` [db ${parts.join(" ")}]` : "";
}

export function errorHandler(
  err: unknown,
  req: import("express").Request,
  res: import("express").Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: import("express").NextFunction,
): void {
  if (err instanceof ValidationError) {
    res.status(422).json({ error: err.code, message: err.message, details: err.details });
    return;
  }
  if (err instanceof NotFoundError) {
    res.status(404).json({ error: "NOT_FOUND", message: err.message });
    return;
  }
  if (err instanceof ForbiddenError) {
    res.status(403).json({ error: "FORBIDDEN", message: err.message });
    return;
  }
  const parsingStatus = requestParsingStatus(err);
  if (parsingStatus !== null) {
    res.status(parsingStatus).json({
      error: parsingStatus === 413 ? "REQUEST_TOO_LARGE" : "INVALID_REQUEST",
      message: parsingStatus === 413 ? "That request was too large to process." : "That request could not be read.",
    });
    return;
  }
  // Never log full raw rows or credentials; log only the error shape, plus which request it was so a user's
  // "unexpected error" can be found in the logs by route.
  // eslint-disable-next-line no-console
  console.error(`Unhandled error on ${req.method} ${req.path}${databaseErrorSummary(err)}:`, err instanceof Error ? err.stack : err);
  res.status(500).json({ error: "INTERNAL_ERROR", message: "An unexpected error occurred." });
}
