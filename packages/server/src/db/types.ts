import type { ReconciliationRow, BlockerCode, LegacyComparisonValues, CatalogViewConfig } from "@cozywinters/shared";
import type { GenericCsvColumnMapping } from "../vendor/genericCsvParser";

// Shared record and filter shapes for both the SQLite (default, native
// Windows) and PostgreSQL (optional, Docker) repository implementations.
// Domain services depend only on these types and the Repository interface
// in Repository.ts -- never on a concrete database driver.

export type UserRole = "admin" | "member";

export interface UserRecord {
  id: string;
  email: string;
  /** Never a real value the client sees; null means "no password set" (Google-only account). */
  passwordHash: string | null;
  role: UserRole;
  googleId: string | null;
  displayName: string | null;
  isActive: boolean;
  /** "Final approver" (Cale, 2026-12-02): may create standing approvals, and later Product Builder final approval/activation. Independent of role. */
  isFinalApprover: boolean;
}

export interface CreateUserInput {
  email: string;
  passwordHash?: string | null;
  googleId?: string | null;
  role: UserRole;
  displayName?: string | null;
}

export interface UpdateUserPatch {
  email?: string;
  role?: UserRole;
  isActive?: boolean;
  displayName?: string | null;
  googleId?: string | null;
  passwordHash?: string | null;
  isFinalApprover?: boolean;
}

export type FileKind =
  | "olliix_workbook"
  | "kh_workbook"
  | "gobi_workbook"
  | "fieldsheer_workbook"
  /** Olliix's emailed "Discontinued Items Notification" workbook. Not a vendor inventory file: it is imported into vendor_discontinued_items on upload and never selected as a run input. */
  | "discontinued_list"
  | "miva_snapshot"
  | "legacy_audit"
  | "post_import_snapshot"
  | "batch_update"
  | "batch_rollback"
  | "batch_exception"
  | "batch_reconciliation"
  | "vendor_exception_report"
  /** A dynamically-configured vendor's file (file_shape 'simple_csv' or 'plugin'). Which vendor is recorded in FileRecord.vendorKey, not in this kind. */
  | "vendor_dynamic"
  /** The dev-site "reset products" reference CSV -- see devReset.ts. Only ever pushed against the development Miva site, never live. */
  | "dev_reset_reference";

export interface FileRecord {
  id: string;
  kind: FileKind;
  originalFilename: string;
  storagePath: string;
  checksumSha256: string;
  sizeBytes: number;
  rowCount: number | null;
  uploadedAt: string;
  /** Set only for kind === "vendor_dynamic"; null for every built-in FileKind. */
  vendorKey: string | null;
  /** Which Miva site this file was pulled from via the API, at the moment of the pull (see getMivaActiveSite()). Null for a manually-uploaded file, or for any file not pulled from Miva. */
  sourceSite: "development" | "live" | null;
  /** Which parser version read this vendor file at upload (e.g. "v2"), for vendors with versioned parsers (see vendor/parserVersions.ts). Null for every other file and for files uploaded before versioning existed. */
  parserVersion: string | null;
  /** User id of whoever uploaded or pulled the file (the Autopilot service user for automatic ones). */
  uploadedBy: string | null;
}

export interface InsertFileInput {
  kind: FileKind;
  originalFilename: string;
  storagePath: string;
  checksumSha256: string;
  sizeBytes: number;
  rowCount?: number;
  uploadedBy: string;
  vendorKey?: string | null;
  sourceSite?: "development" | "live" | null;
  parserVersion?: string | null;
}

// ---------- Vendor configs ----------

export type VendorFileShape = "custom" | "simple_csv" | "plugin";
export type VendorMatchStrategy = "upc-to-gtin" | "sku-to-mpn" | "upc-or-sku";

export interface VendorConfigRecord {
  vendorKey: string;
  vendorLabel: string;
  inStockThreshold: number;
  timezone: string;
  brandAllowlist: string[];
  matchStrategy: VendorMatchStrategy;
  missingBlockerCode: BlockerCode | null;
  /** Units below which an End of Life / Discontinued row becomes NLA. null = vendor not opted in (see VendorRuleConfig.discontinuedThreshold). */
  discontinuedThreshold: number | null;
  /** One vendor row matching several Miva products with the same identifier updates all of them instead of being blocked (see VendorRuleConfig.updateAllOnSharedKey). */
  updateAllOnSharedKey: boolean;
  fileShape: VendorFileShape;
  columnMapping: GenericCsvColumnMapping | null;
  pluginFilename: string | null;
  /** The parser version tried first for this vendor (see vendor/parserVersions.ts). null = the vendor default; only meaningful for vendors with more than one parser. */
  activeParserVersion: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InsertVendorConfigInput {
  vendorKey: string;
  vendorLabel: string;
  inStockThreshold: number;
  timezone: string;
  brandAllowlist: string[];
  matchStrategy: VendorMatchStrategy;
  missingBlockerCode?: BlockerCode | null;
  fileShape: VendorFileShape;
  columnMapping?: GenericCsvColumnMapping | null;
  pluginFilename?: string | null;
}

export interface UpdateVendorConfigPatch {
  vendorLabel?: string;
  inStockThreshold?: number;
  timezone?: string;
  brandAllowlist?: string[];
  matchStrategy?: VendorMatchStrategy;
  columnMapping?: GenericCsvColumnMapping | null;
  /** null clears it (vendor opts out of lifecycle-aware NLA handling). */
  discontinuedThreshold?: number | null;
  updateAllOnSharedKey?: boolean;
  /** Which registered parser version to try first; null resets to the vendor default. */
  activeParserVersion?: string | null;
  isActive?: boolean;
}

// ---------- Vendor discontinued items ----------

export interface DiscontinuedItemInput {
  normalizedUpc: string;
  itemNo: string | null;
  description: string | null;
  division: string | null;
  category: string | null;
  /** ISO date (YYYY-MM-DD). */
  discontinuedDate: string | null;
}

export interface DiscontinuedItemRecord extends DiscontinuedItemInput {
  vendorKey: string;
  sourceFileId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Set when someone chose "Bring back": the item is then not on the list for runs (see migration 0018). */
  revivedAt: string | null;
  revivedBy: string | null;
  /** The discontinued date the item carried when it was brought back. A later notification with a newer date puts it back on the list. */
  revivedDiscontinuedDate: string | null;
  /** "list" = from a discontinued-items file (Olliix); "vendor_file" = flagged by the vendor's own inventory file (Gobi), stored once brought back. */
  source: DiscontinuedItemSource;
}

export type DiscontinuedItemSource = "list" | "vendor_file";

export interface UpsertDiscontinuedItemsResult {
  added: number;
  updated: number;
  /** Brought-back items that this upload put back on the list because it carried a newer discontinued date. */
  relisted: number;
}

// ---------- Catalog views ----------

export interface CatalogViewRecord {
  id: string;
  name: string;
  ownerUserId: string;
  isShared: boolean;
  config: CatalogViewConfig;
  createdAt: string;
  updatedAt: string;
}

export interface InsertCatalogViewInput {
  name: string;
  ownerUserId: string;
  isShared: boolean;
  config: CatalogViewConfig;
}

export interface UpdateCatalogViewPatch {
  name?: string;
  isShared?: boolean;
  config?: CatalogViewConfig;
}

export type RunStatus = "validating" | "normalizing" | "matching" | "calculating" | "ready" | "failed";

export interface RunRecord {
  id: string;
  vendorFileId: string;
  mivaFileId: string;
  ruleId: string;
  ruleConfigHash: string;
  runDate: string;
  status: RunStatus;
  failureReason: string | null;
  createdAt: string;
  closedAt: string | null;
  /** Parser version that read the run's vendor file (from the file record); null for vendors without versioned parsers and for files stored before versioning existed. Filled by listRuns/findRunById only. */
  parserVersion: string | null;
  /** User id who created the run (the Autopilot service user for automatic runs). */
  createdBy: string | null;
}

export interface InsertRunInput {
  vendorFileId: string;
  mivaFileId: string;
  ruleId: string;
  ruleConfigHash: string;
  runDate: string;
  status: RunStatus;
  createdBy: string;
}

export interface ReconciliationRowRecord extends ReconciliationRow {
  id: string;
  runId: string;
}

export interface DecisionRecord {
  id: string;
  reconciliationRowId: string;
  runId: string;
  status: "PENDING" | "APPROVED" | "APPROVED_WARNING_ACK" | "REJECTED";
  warningsAtDecision: string[];
  decidedAt: string | null;
  batchId: string | null;
  locked: boolean;
  /** Set when a standing approval decided this row automatically; null when a person did. */
  standingApprovalId: string | null;
}

export interface StandingApprovalRecord {
  id: string;
  vendorKey: string;
  scope: "SHARED_MIVA_KEY" | "VENDOR_SKU_REPLACED";
  groupKey: string;
  fingerprint: string;
  summary: string;
  sourceRunId: string | null;
  createdBy: string;
  createdByName: string | null;
  createdAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
}

export interface InsertStandingApprovalInput {
  vendorKey: string;
  scope: StandingApprovalRecord["scope"];
  groupKey: string;
  fingerprint: string;
  summary: string;
  sourceRunId: string;
  createdBy: string;
}

export interface ReviewRowView {
  row: ReconciliationRowRecord;
  decision: DecisionRecord;
}

export interface RowFilter {
  reviewClass?: string[];
  changed?: boolean;
  decisionStatus?: string[];
  matchOutcome?: string[];
  search?: string;
}

export interface BatchRecord {
  id: string;
  runId: string;
  updateFileId: string | null;
  rollbackFileId: string | null;
  exceptionFileId: string | null;
  reconciliationFileId: string | null;
  importStatus: string;
  createdAt: string;
  rolledBackAt: string | null;
  /** User id who generated the batch. */
  createdBy: string | null;
}

export interface InsertBatchInput {
  runId: string;
  updateFileId: string;
  rollbackFileId: string;
  exceptionFileId: string;
  reconciliationFileId: string;
  createdBy: string;
}

export interface LegacyComparisonRowInput {
  sourceRowNumber: number | null;
  productCode: string | null;
  itemNo: string | null;
  rawUpc: string | null;
  itemName: string | null;
  comparisonClass: string;
  deviationId: string | null;
  note: string;
  ourValues: LegacyComparisonValues | null;
  legacyValues: LegacyComparisonValues | null;
  mivaValues: LegacyComparisonValues | null;
}

export interface LegacyComparisonRowRecord extends LegacyComparisonRowInput {
  id: string;
  legacyComparisonId: string;
}

export interface PostImportVerificationRowInput {
  productCode: string;
  result: string;
  reason: string;
}

export interface PostImportVerificationRowRecord extends PostImportVerificationRowInput {
  id: string;
  verificationId: string;
}

export interface AuditLogInput {
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  details?: Record<string, unknown>;
}

export interface DataSizeAlertThresholds {
  reconciliationRows: number;
  totalFileBytes: number;
}

export const DEFAULT_DATA_SIZE_ALERT_THRESHOLDS: DataSizeAlertThresholds = {
  reconciliationRows: 250_000,
  totalFileBytes: 500 * 1024 * 1024,
};

export interface DataStats {
  reconciliationRows: number;
  totalFileBytes: number;
  thresholds: DataSizeAlertThresholds;
}

/** Which Miva store's credentials (env vars) and push-confirmation behavior are active. "live" always requires push confirmation; only "development" skips it. */
export type MivaActiveSite = "development" | "live";

/** Which categories of data a Clear Data run should touch. Each is independently selectable; at least one must be true. */
export interface ClearDataScope {
  /** Runs and everything hanging off them (reconciliation rows, decisions, batches, legacy comparisons, post-import verifications) plus their exclusively-referenced files. */
  runHistory: boolean;
  /** Only applies when runHistory is true. null clears every run regardless of age. */
  runHistoryBeforeDate: string | null;
  /** Miva catalog snapshot files (kind miva_snapshot/post_import_snapshot) not referenced by anything still being kept. */
  catalog: boolean;
  /** Only applies when catalog is true. When set, only catalog files uploaded before this date are cleared; omitted or null clears every unreferenced catalog file (the manual Clear Data page). */
  catalogBeforeDate?: string | null;
  /** The admin-only audit_log table -- off by default everywhere in the UI since it's the app's own record of who cleared what; the clear action itself is always re-logged as the first entry afterward. */
  activityLog: boolean;
}

export interface ClearDataCounts {
  runs: number;
  batches: number;
  reconciliationRows: number;
  decisions: number;
  legacyComparisons: number;
  postImportVerifications: number;
  /** Files deleted across every selected category (run-history files + catalog files combined). */
  files: number;
  totalFileBytes: number;
  activityLogEntries: number;
}

export interface ClearDataResult extends ClearDataCounts {
  /** Storage paths (relative to UPLOAD_DIR) of files whose DB rows were deleted -- the caller unlinks these from disk after the DB commit succeeds. */
  deletedFileStoragePaths: string[];
}

export interface AuditLogRecord {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export type AutopilotOutcome = "REVIEWED" | "HELD" | "DUPLICATE" | "REJECTED" | "IGNORED" | "FAILED";

export interface AutopilotMessageRecord {
  id: string;
  /** The email's own Message-ID header; unique, so a message is never handled twice. */
  messageId: string;
  sender: string | null;
  subject: string | null;
  outcome: AutopilotOutcome;
  vendorKey: string | null;
  fileId: string | null;
  runId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface InsertAutopilotMessageInput {
  messageId: string;
  sender: string | null;
  subject: string | null;
  outcome: AutopilotOutcome;
  vendorKey?: string | null;
  fileId?: string | null;
  runId?: string | null;
  details?: Record<string, unknown>;
}
