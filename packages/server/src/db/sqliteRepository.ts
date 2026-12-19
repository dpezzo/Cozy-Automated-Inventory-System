import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { ManagedValues, ReconciliationRow, WarehouseCode } from "@cozywinters/shared";
import { parseCatalogViewConfig } from "@cozywinters/shared";
import type { Repository } from "./Repository";
import { relistsRevivedItem } from "./discontinuedRevival";
import type {
  UserRecord,
  CreateUserInput,
  UpdateUserPatch,
  FileKind,
  FileRecord,
  InsertFileInput,
  RunRecord,
  RunStatus,
  InsertRunInput,
  ReconciliationRowRecord,
  DecisionRecord,
  ReviewRowView,
  RowFilter,
  BatchRecord,
  InsertBatchInput,
  LegacyComparisonRowInput,
  PostImportVerificationRowInput,
  AuditLogInput,
  AuditLogRecord,
  DataStats,
  DataSizeAlertThresholds,
  MivaActiveSite,
  ClearDataCounts,
  ClearDataResult,
  ClearDataScope,
  VendorConfigRecord,
  InsertVendorConfigInput,
  UpdateVendorConfigPatch,
  DiscontinuedItemInput,
  DiscontinuedItemRecord,
  DiscontinuedItemSource,
  UpsertDiscontinuedItemsResult,
  CatalogViewRecord,
  InsertCatalogViewInput,
  UpdateCatalogViewPatch,
  AutopilotMessageRecord,
  InsertAutopilotMessageInput,
  StandingApprovalRecord,
  InsertStandingApprovalInput,
} from "./types";
import { DEFAULT_DATA_SIZE_ALERT_THRESHOLDS } from "./types";
import { defaultSqlitePath } from "../config/paths";
import { runSqliteMigrations } from "./sqliteMigrate";

function nowIso(): string {
  return new Date().toISOString();
}

function toIntBool(value: boolean): number {
  return value ? 1 : 0;
}

function fromIntBool(value: unknown): boolean {
  return Number(value) === 1;
}

function inClause(n: number): string {
  return `(${Array.from({ length: n }, () => "?").join(",")})`;
}

const DATA_SIZE_ALERT_SETTINGS_KEY = "data_size_alert_thresholds";
const MIVA_ACTIVE_SITE_SETTINGS_KEY = "miva_active_site";
const DEV_RESET_REFERENCE_FILE_SETTINGS_KEY = "dev_reset_reference_file_id";
const REPORT_RECIPIENT_EMAIL_SETTINGS_KEY = "report_recipient_email";
const REPORT_ENABLED_SETTINGS_KEY = "report_enabled";
const DEFAULT_REPORT_RECIPIENT_EMAIL = "dev@delutti.com";
const IDLE_TIMEOUT_MINUTES_SETTINGS_KEY = "idle_timeout_minutes";
const DEFAULT_IDLE_TIMEOUT_MINUTES = 30;

/**
 * password_hash stays NOT NULL at the schema level (see
 * migrations-sqlite/0002_users_roles_and_google.sql) -- a Google-only user
 * is stored with this sentinel instead of a real hash. It is never a valid
 * bcrypt hash, so bcrypt.compare against it always returns false.
 */
const PASSWORD_HASH_SENTINEL = "";

function mapUserRow(row: Record<string, unknown>): UserRecord {
  const passwordHash = row.password_hash as string;
  return {
    id: row.id as string,
    email: row.email as string,
    passwordHash: passwordHash === PASSWORD_HASH_SENTINEL ? null : passwordHash,
    role: row.role as UserRecord["role"],
    googleId: (row.google_id as string | null) ?? null,
    displayName: (row.display_name as string | null) ?? null,
    isActive: fromIntBool(row.is_active),
    isFinalApprover: fromIntBool(row.is_final_approver ?? 0),
  };
}

function mapStandingApprovalRow(row: Record<string, unknown>): StandingApprovalRecord {
  return {
    id: row.id as string,
    vendorKey: row.vendor_key as string,
    scope: row.scope as StandingApprovalRecord["scope"],
    groupKey: row.group_key as string,
    fingerprint: row.fingerprint as string,
    summary: row.summary as string,
    sourceRunId: (row.source_run_id as string | null) ?? null,
    createdBy: row.created_by as string,
    createdByName: (row.created_by_name as string | null) ?? null,
    createdAt: row.created_at as string,
    revokedBy: (row.revoked_by as string | null) ?? null,
    revokedAt: (row.revoked_at as string | null) ?? null,
  };
}

export class SqliteRepository implements Repository {
  private db: DatabaseSync | null = null;
  private readonly dbPath: string;

  constructor(dbPath: string = defaultSqlitePath()) {
    this.dbPath = dbPath;
  }

  async init(): Promise<void> {
    runSqliteMigrations(this.dbPath);
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
  }

  async close(): Promise<void> {
    this.db?.close();
    this.db = null;
  }

  private conn(): DatabaseSync {
    if (!this.db) throw new Error("SqliteRepository.init() must be called before use.");
    return this.db;
  }

  /** Exposed for the SQLite-backed express-session store, which needs the raw connection. */
  getRawConnection(): DatabaseSync {
    return this.conn();
  }

  // ---------- Users ----------

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const row = this.conn()
      .prepare("SELECT * FROM users WHERE email = ?")
      .get(email.toLowerCase().trim()) as Record<string, unknown> | undefined;
    return row ? mapUserRow(row) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const row = this.conn().prepare("SELECT * FROM users WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? mapUserRow(row) : null;
  }

  async findUserByGoogleId(googleId: string): Promise<UserRecord | null> {
    const row = this.conn().prepare("SELECT * FROM users WHERE google_id = ?").get(googleId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapUserRow(row) : null;
  }

  async upsertUser(email: string, passwordHash: string): Promise<UserRecord> {
    const normalized = email.toLowerCase().trim();
    const existing = await this.findUserByEmail(normalized);
    const id = existing?.id ?? randomUUID();
    this.conn()
      .prepare(
        `INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET password_hash = excluded.password_hash`,
      )
      .run(id, normalized, passwordHash);
    const row = this.conn().prepare("SELECT * FROM users WHERE id = ?").get(id) as Record<string, unknown>;
    return mapUserRow(row);
  }

  async listUsers(): Promise<UserRecord[]> {
    const rows = this.conn().prepare("SELECT * FROM users ORDER BY email").all() as Record<string, unknown>[];
    return rows.map(mapUserRow);
  }

  async createUser(input: CreateUserInput): Promise<UserRecord> {
    const id = randomUUID();
    const normalized = input.email.toLowerCase().trim();
    this.conn()
      .prepare(
        `INSERT INTO users (id, email, password_hash, google_id, role, display_name)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        normalized,
        input.passwordHash ?? PASSWORD_HASH_SENTINEL,
        input.googleId ?? null,
        input.role,
        input.displayName ?? null,
      );
    const row = this.conn().prepare("SELECT * FROM users WHERE id = ?").get(id) as Record<string, unknown>;
    return mapUserRow(row);
  }

  async updateUser(id: string, patch: UpdateUserPatch): Promise<UserRecord> {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    if (patch.email !== undefined) {
      sets.push("email = ?");
      params.push(patch.email);
    }
    if (patch.role !== undefined) {
      sets.push("role = ?");
      params.push(patch.role);
    }
    if (patch.isActive !== undefined) {
      sets.push("is_active = ?");
      params.push(toIntBool(patch.isActive));
    }
    if (patch.displayName !== undefined) {
      sets.push("display_name = ?");
      params.push(patch.displayName);
    }
    if (patch.googleId !== undefined) {
      sets.push("google_id = ?");
      params.push(patch.googleId);
    }
    if (patch.passwordHash !== undefined) {
      sets.push("password_hash = ?");
      params.push(patch.passwordHash ?? PASSWORD_HASH_SENTINEL);
    }
    if (patch.isFinalApprover !== undefined) {
      sets.push("is_final_approver = ?");
      params.push(toIntBool(patch.isFinalApprover));
    }
    if (sets.length > 0) {
      this.conn()
        .prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`)
        .run(...params, id);
    }
    const row = this.conn().prepare("SELECT * FROM users WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) throw new Error(`User ${id} not found.`);
    return mapUserRow(row);
  }

  async deleteUser(id: string): Promise<void> {
    this.conn().prepare("UPDATE users SET is_active = 0 WHERE id = ?").run(id);
  }

  // ---------- Files ----------

  async insertFile(input: InsertFileInput): Promise<FileRecord> {
    const id = randomUUID();
    const uploadedAt = nowIso();
    this.conn()
      .prepare(
        `INSERT INTO files (id, kind, original_filename, storage_path, checksum_sha256, size_bytes, row_count, uploaded_by, uploaded_at, vendor_key, source_site, parser_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.kind,
        input.originalFilename,
        input.storagePath,
        input.checksumSha256,
        input.sizeBytes,
        input.rowCount ?? null,
        input.uploadedBy,
        uploadedAt,
        input.vendorKey ?? null,
        input.sourceSite ?? null,
        input.parserVersion ?? null,
      );
    return {
      id,
      kind: input.kind,
      originalFilename: input.originalFilename,
      storagePath: input.storagePath,
      checksumSha256: input.checksumSha256,
      sizeBytes: input.sizeBytes,
      rowCount: input.rowCount ?? null,
      uploadedAt,
      vendorKey: input.vendorKey ?? null,
      sourceSite: input.sourceSite ?? null,
      parserVersion: input.parserVersion ?? null,
      uploadedBy: input.uploadedBy,
    };
  }

  async findFileByChecksum(kind: FileKind, checksum: string): Promise<FileRecord | null> {
    const row = this.conn()
      .prepare("SELECT * FROM files WHERE kind = ? AND checksum_sha256 = ? ORDER BY uploaded_at DESC LIMIT 1")
      .get(kind, checksum) as Record<string, unknown> | undefined;
    return row ? mapFileRow(row) : null;
  }

  async findFileById(id: string): Promise<FileRecord | null> {
    const row = this.conn().prepare("SELECT * FROM files WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? mapFileRow(row) : null;
  }

  async listFiles(kind?: FileKind, since?: string): Promise<FileRecord[]> {
    const where: string[] = [];
    const args: string[] = [];
    if (kind) {
      where.push("kind = ?");
      args.push(kind);
    }
    if (since) {
      where.push("uploaded_at >= ?");
      args.push(since);
    }
    const sql = `SELECT * FROM files${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY uploaded_at DESC LIMIT ${since ? 1000 : 50}`;
    return (this.conn().prepare(sql).all(...args) as Record<string, unknown>[]).map(mapFileRow);
  }

  // ---------- Runs ----------

  async insertRun(input: InsertRunInput): Promise<RunRecord> {
    const id = randomUUID();
    const createdAt = nowIso();
    this.conn()
      .prepare(
        `INSERT INTO runs (id, vendor_file_id, miva_file_id, rule_id, rule_config_hash, run_date, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.vendorFileId,
        input.mivaFileId,
        input.ruleId,
        input.ruleConfigHash,
        input.runDate,
        input.status,
        input.createdBy,
        createdAt,
      );
    return {
      id,
      vendorFileId: input.vendorFileId,
      mivaFileId: input.mivaFileId,
      ruleId: input.ruleId,
      ruleConfigHash: input.ruleConfigHash,
      runDate: input.runDate,
      status: input.status,
      failureReason: null,
      createdAt,
      closedAt: null,
      parserVersion: null,
      createdBy: input.createdBy,
    };
  }

  async updateRunStatus(runId: string, status: RunStatus, failureReason?: string): Promise<void> {
    this.conn()
      .prepare("UPDATE runs SET status = ?, failure_reason = ? WHERE id = ?")
      .run(status, failureReason ?? null, runId);
  }

  async setRunRuleInfo(runId: string, ruleId: string, ruleConfigHash: string): Promise<void> {
    this.conn().prepare("UPDATE runs SET rule_id = ?, rule_config_hash = ? WHERE id = ?").run(ruleId, ruleConfigHash, runId);
  }

  async findRunById(id: string): Promise<RunRecord | null> {
    const row = this.conn()
      .prepare("SELECT r.*, f.parser_version AS parser_version FROM runs r LEFT JOIN files f ON f.id = r.vendor_file_id WHERE r.id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapRunRow(row) : null;
  }

  async listRuns(): Promise<RunRecord[]> {
    const rows = this.conn()
      .prepare(
        "SELECT r.*, f.parser_version AS parser_version FROM runs r LEFT JOIN files f ON f.id = r.vendor_file_id ORDER BY r.created_at DESC LIMIT 50",
      )
      .all() as Record<string, unknown>[];
    return rows.map(mapRunRow);
  }

  // ---------- Reconciliation rows + decisions ----------

  async insertReconciliationRows(runId: string, rows: ReconciliationRow[]): Promise<void> {
    const db = this.conn();
    db.exec("BEGIN");
    try {
      const insertRow = db.prepare(
        `INSERT INTO reconciliation_rows
          (id, run_id, source_row_number, item_no, raw_upc, normalized_upc, description, product_code,
           match_outcome, review_class, warning_codes, blocker_codes, total_qty_raw,
           expected_date, expected_date_sources, current_values, proposed_values, changed, is_eligible_for_approval, product_phase, sku_siblings, standing_approval)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      const insertDecision = db.prepare(
        `INSERT INTO decisions (id, reconciliation_row_id, run_id, status, warnings_at_decision) VALUES (?, ?, ?, 'PENDING', '[]')`,
      );
      for (const r of rows) {
        const id = randomUUID();
        insertRow.run(
          id,
          runId,
          r.sourceRowNumber,
          r.itemNo,
          r.rawUpc,
          r.normalizedUpc,
          r.description,
          r.productCode,
          r.matchOutcome,
          r.reviewClass,
          JSON.stringify(r.warningCodes),
          JSON.stringify(r.blockerCodes),
          r.totalQtyRaw,
          r.expectedDate,
          JSON.stringify(r.expectedDateSources),
          JSON.stringify(r.current),
          JSON.stringify(r.proposed),
          toIntBool(r.changed),
          toIntBool(r.isEligibleForApproval),
          r.productPhase ?? null,
          r.skuSiblings ? JSON.stringify(r.skuSiblings) : null,
          r.standingApproval ? JSON.stringify(r.standingApproval) : null,
        );
        insertDecision.run(randomUUID(), id, runId);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  async listRunRows(runId: string, filter: RowFilter = {}): Promise<ReviewRowView[]> {
    const clauses: string[] = ["rr.run_id = ?"];
    const params: (string | number)[] = [runId];

    if (filter.reviewClass && filter.reviewClass.length > 0) {
      clauses.push(`rr.review_class IN (${filter.reviewClass.map(() => "?").join(",")})`);
      params.push(...filter.reviewClass);
    }
    if (filter.changed !== undefined) {
      clauses.push("rr.changed = ?");
      params.push(toIntBool(filter.changed));
    }
    if (filter.decisionStatus && filter.decisionStatus.length > 0) {
      clauses.push(`d.status IN (${filter.decisionStatus.map(() => "?").join(",")})`);
      params.push(...filter.decisionStatus);
    }
    if (filter.matchOutcome && filter.matchOutcome.length > 0) {
      clauses.push(`rr.match_outcome IN (${filter.matchOutcome.map(() => "?").join(",")})`);
      params.push(...filter.matchOutcome);
    }
    if (filter.search) {
      const term = `%${filter.search.toLowerCase()}%`;
      clauses.push(
        "(LOWER(COALESCE(rr.item_no, '')) LIKE ? OR LOWER(COALESCE(rr.product_code, '')) LIKE ? OR LOWER(COALESCE(rr.raw_upc, '')) LIKE ?)",
      );
      params.push(term, term, term);
    }

    const rows = this.conn()
      .prepare(
        `SELECT rr.*, d.id AS decision_id, d.status AS decision_status, d.warnings_at_decision, d.decided_at, d.batch_id, d.locked, d.standing_approval_id
         FROM reconciliation_rows rr
         JOIN decisions d ON d.reconciliation_row_id = rr.id
         WHERE ${clauses.join(" AND ")}
         ORDER BY (rr.source_row_number IS NULL), rr.source_row_number, rr.product_code`,
      )
      .all(...params) as Record<string, unknown>[];

    return rows.map(mapReviewRowView);
  }

  async getRunRow(runId: string, rowId: string): Promise<ReviewRowView | null> {
    const row = this.conn()
      .prepare(
        `SELECT rr.*, d.id AS decision_id, d.status AS decision_status, d.warnings_at_decision, d.decided_at, d.batch_id, d.locked, d.standing_approval_id
         FROM reconciliation_rows rr
         JOIN decisions d ON d.reconciliation_row_id = rr.id
         WHERE rr.run_id = ? AND rr.id = ?`,
      )
      .get(runId, rowId) as Record<string, unknown> | undefined;
    return row ? mapReviewRowView(row) : null;
  }

  async getRowsByIds(runId: string, ids: string[]): Promise<ReviewRowView[]> {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.conn()
      .prepare(
        `SELECT rr.*, d.id AS decision_id, d.status AS decision_status, d.warnings_at_decision, d.decided_at, d.batch_id, d.locked, d.standing_approval_id
         FROM reconciliation_rows rr
         JOIN decisions d ON d.reconciliation_row_id = rr.id
         WHERE rr.run_id = ? AND rr.id IN (${placeholders})`,
      )
      .all(runId, ...ids) as Record<string, unknown>[];
    return rows.map(mapReviewRowView);
  }

  async setDecision(
    reconciliationRowId: string,
    status: DecisionRecord["status"],
    warningsAtDecision: string[],
    decidedBy: string,
    standingApprovalId: string | null = null,
  ): Promise<void> {
    this.conn()
      .prepare(
        `UPDATE decisions
         SET status = ?, warnings_at_decision = ?, decided_by = ?, decided_at = ?, standing_approval_id = ?
         WHERE reconciliation_row_id = ? AND locked = 0`,
      )
      .run(status, JSON.stringify(warningsAtDecision), decidedBy, nowIso(), standingApprovalId, reconciliationRowId);
  }

  async listStandingApprovals(): Promise<StandingApprovalRecord[]> {
    const rows = this.conn()
      .prepare(
        `SELECT sa.*, COALESCE(u.display_name, u.email) AS created_by_name
         FROM standing_approvals sa LEFT JOIN users u ON u.id = sa.created_by
         ORDER BY sa.created_at DESC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map(mapStandingApprovalRow);
  }

  async insertStandingApproval(input: InsertStandingApprovalInput): Promise<StandingApprovalRecord> {
    const db = this.conn();
    const id = randomUUID();
    const now = nowIso();
    db.exec("BEGIN");
    try {
      db.prepare(
        `UPDATE standing_approvals SET revoked_at = ?, revoked_by = ?
         WHERE vendor_key = ? AND scope = ? AND group_key = ? AND revoked_at IS NULL`,
      ).run(now, input.createdBy, input.vendorKey, input.scope, input.groupKey);
      db.prepare(
        `INSERT INTO standing_approvals (id, vendor_key, scope, group_key, fingerprint, summary, source_run_id, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      ).run(id, input.vendorKey, input.scope, input.groupKey, input.fingerprint, input.summary, input.sourceRunId, input.createdBy, now);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return (await this.listStandingApprovals()).find((a) => a.id === id)!;
  }

  async revokeStandingApproval(id: string, revokedBy: string): Promise<StandingApprovalRecord | null> {
    this.conn()
      .prepare("UPDATE standing_approvals SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL")
      .run(nowIso(), revokedBy, id);
    return (await this.listStandingApprovals()).find((a) => a.id === id) ?? null;
  }

  async lockDecisionsForBatch(reconciliationRowIds: string[], batchId: string): Promise<void> {
    if (reconciliationRowIds.length === 0) return;
    const db = this.conn();
    const stmt = db.prepare("UPDATE decisions SET locked = 1, batch_id = ? WHERE reconciliation_row_id = ?");
    db.exec("BEGIN");
    try {
      for (const id of reconciliationRowIds) stmt.run(batchId, id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  // ---------- Batches ----------

  async insertBatch(input: InsertBatchInput): Promise<BatchRecord> {
    const id = randomUUID();
    const createdAt = nowIso();
    this.conn()
      .prepare(
        `INSERT INTO batches (id, run_id, update_file_id, rollback_file_id, exception_file_id, reconciliation_file_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.runId,
        input.updateFileId,
        input.rollbackFileId,
        input.exceptionFileId,
        input.reconciliationFileId,
        input.createdBy,
        createdAt,
      );
    return {
      id,
      runId: input.runId,
      updateFileId: input.updateFileId,
      rollbackFileId: input.rollbackFileId,
      exceptionFileId: input.exceptionFileId,
      reconciliationFileId: input.reconciliationFileId,
      importStatus: "GENERATED",
      createdAt,
      rolledBackAt: null,
      createdBy: input.createdBy,
    };
  }

  async findBatchById(id: string): Promise<BatchRecord | null> {
    const row = this.conn().prepare("SELECT * FROM batches WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? mapBatchRow(row) : null;
  }

  async listBatchesForRun(runId: string): Promise<BatchRecord[]> {
    const rows = this.conn().prepare("SELECT * FROM batches WHERE run_id = ? ORDER BY created_at DESC").all(runId) as Record<
      string,
      unknown
    >[];
    return rows.map(mapBatchRow);
  }

  async listAllBatches(): Promise<BatchRecord[]> {
    const rows = this.conn().prepare("SELECT * FROM batches ORDER BY created_at DESC LIMIT 50").all() as Record<
      string,
      unknown
    >[];
    return rows.map(mapBatchRow);
  }

  async updateBatchImportStatus(batchId: string, status: string): Promise<void> {
    this.conn().prepare("UPDATE batches SET import_status = ? WHERE id = ?").run(status, batchId);
  }

  async markBatchRolledBack(batchId: string): Promise<void> {
    this.conn()
      .prepare("UPDATE batches SET rolled_back_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
      .run(batchId);
  }

  // ---------- Legacy comparison ----------

  async insertLegacyComparison(
    runId: string,
    legacyFileId: string,
    createdBy: string,
    results: LegacyComparisonRowInput[],
  ): Promise<string> {
    const db = this.conn();
    const comparisonId = randomUUID();
    db.exec("BEGIN");
    try {
      db.prepare("INSERT INTO legacy_comparisons (id, run_id, legacy_file_id, created_by) VALUES (?, ?, ?, ?)").run(
        comparisonId,
        runId,
        legacyFileId,
        createdBy,
      );
      const insertRow = db.prepare(
        `INSERT INTO legacy_comparison_rows (id, legacy_comparison_id, source_row_number, product_code, item_no, raw_upc, item_name, comparison_class, deviation_id, note, our_values, legacy_values, miva_values)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of results) {
        insertRow.run(
          randomUUID(),
          comparisonId,
          r.sourceRowNumber,
          r.productCode,
          r.itemNo,
          r.rawUpc,
          r.itemName,
          r.comparisonClass,
          r.deviationId,
          r.note,
          r.ourValues ? JSON.stringify(r.ourValues) : null,
          r.legacyValues ? JSON.stringify(r.legacyValues) : null,
          r.mivaValues ? JSON.stringify(r.mivaValues) : null,
        );
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return comparisonId;
  }

  async getLegacyComparisonRows(comparisonId: string): Promise<Record<string, unknown>[]> {
    const rows = this.conn()
      .prepare(
        "SELECT * FROM legacy_comparison_rows WHERE legacy_comparison_id = ? ORDER BY (source_row_number IS NULL), source_row_number, product_code",
      )
      .all(comparisonId) as Record<string, unknown>[];
    // our_values/legacy_values are stored as JSON TEXT (SQLite has no jsonb) --
    // parse them back to objects here so this matches what the Postgres
    // driver already hands back automatically for its jsonb columns.
    return rows.map((row) => ({
      ...row,
      our_values: row.our_values ? JSON.parse(row.our_values as string) : null,
      legacy_values: row.legacy_values ? JSON.parse(row.legacy_values as string) : null,
      miva_values: row.miva_values ? JSON.parse(row.miva_values as string) : null,
    }));
  }

  async listLegacyComparisonsForRun(runId: string): Promise<Record<string, unknown>[]> {
    return this.conn().prepare("SELECT * FROM legacy_comparisons WHERE run_id = ? ORDER BY created_at DESC").all(
      runId,
    ) as Record<string, unknown>[];
  }

  // ---------- Post-import verification ----------

  async insertPostImportVerification(
    batchId: string,
    postImportFileId: string,
    createdBy: string,
    results: PostImportVerificationRowInput[],
  ): Promise<string> {
    const db = this.conn();
    const verificationId = randomUUID();
    db.exec("BEGIN");
    try {
      db.prepare("INSERT INTO post_import_verifications (id, batch_id, post_import_file_id, created_by) VALUES (?, ?, ?, ?)").run(
        verificationId,
        batchId,
        postImportFileId,
        createdBy,
      );
      const insertRow = db.prepare(
        "INSERT INTO post_import_verification_rows (id, verification_id, product_code, result, reason) VALUES (?, ?, ?, ?, ?)",
      );
      for (const r of results) {
        insertRow.run(randomUUID(), verificationId, r.productCode, r.result, r.reason);
      }
      const anyFail = results.some((r) => r.result === "FAIL");
      db.prepare("UPDATE batches SET import_status = ? WHERE id = ?").run(
        anyFail ? "VERIFICATION_FAILED" : "VERIFIED",
        batchId,
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return verificationId;
  }

  async getPostImportVerificationRows(verificationId: string): Promise<Record<string, unknown>[]> {
    return this.conn().prepare("SELECT * FROM post_import_verification_rows WHERE verification_id = ? ORDER BY product_code").all(
      verificationId,
    ) as Record<string, unknown>[];
  }

  async listPostImportVerificationsForBatch(batchId: string): Promise<Record<string, unknown>[]> {
    return this.conn()
      .prepare("SELECT * FROM post_import_verifications WHERE batch_id = ? ORDER BY created_at DESC")
      .all(batchId) as Record<string, unknown>[];
  }

  // ---------- Audit log ----------

  async insertAuditLog(input: AuditLogInput): Promise<void> {
    this.conn()
      .prepare("INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), input.actorId, input.action, input.entityType, input.entityId, JSON.stringify(input.details ?? {}));
  }

  async getDataStats(): Promise<DataStats> {
    const rows = this.conn().prepare("SELECT COUNT(*) AS c FROM reconciliation_rows").get() as { c: number };
    const files = this.conn().prepare("SELECT COALESCE(SUM(size_bytes), 0) AS b FROM files").get() as { b: number };
    return { reconciliationRows: rows.c, totalFileBytes: files.b, thresholds: this.readDataSizeAlertThresholds() };
  }

  private readDataSizeAlertThresholds(): DataSizeAlertThresholds {
    const row = this.conn().prepare("SELECT value FROM app_settings WHERE key = ?").get(DATA_SIZE_ALERT_SETTINGS_KEY) as
      | { value: string }
      | undefined;
    if (!row) return DEFAULT_DATA_SIZE_ALERT_THRESHOLDS;
    try {
      return { ...DEFAULT_DATA_SIZE_ALERT_THRESHOLDS, ...JSON.parse(row.value) };
    } catch {
      return DEFAULT_DATA_SIZE_ALERT_THRESHOLDS;
    }
  }

  async setDataSizeAlertThresholds(thresholds: DataSizeAlertThresholds): Promise<void> {
    this.conn()
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(DATA_SIZE_ALERT_SETTINGS_KEY, JSON.stringify(thresholds), nowIso());
  }

  async resetDataSizeAlertThresholds(): Promise<void> {
    this.conn().prepare("DELETE FROM app_settings WHERE key = ?").run(DATA_SIZE_ALERT_SETTINGS_KEY);
  }

  async getMivaActiveSite(): Promise<MivaActiveSite> {
    const row = this.conn().prepare("SELECT value FROM app_settings WHERE key = ?").get(MIVA_ACTIVE_SITE_SETTINGS_KEY) as
      | { value: string }
      | undefined;
    return row?.value === "live" ? "live" : "development";
  }

  async setMivaActiveSite(site: MivaActiveSite): Promise<void> {
    this.conn()
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(MIVA_ACTIVE_SITE_SETTINGS_KEY, site, nowIso());
  }

  async getDevResetReferenceFileId(): Promise<string | null> {
    const row = this.conn()
      .prepare("SELECT value FROM app_settings WHERE key = ?")
      .get(DEV_RESET_REFERENCE_FILE_SETTINGS_KEY) as { value: string } | undefined;
    return row?.value ?? null;
  }

  async setDevResetReferenceFileId(fileId: string): Promise<void> {
    this.conn()
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(DEV_RESET_REFERENCE_FILE_SETTINGS_KEY, fileId, nowIso());
  }

  async getReportRecipientEmail(): Promise<string> {
    const row = this.conn()
      .prepare("SELECT value FROM app_settings WHERE key = ?")
      .get(REPORT_RECIPIENT_EMAIL_SETTINGS_KEY) as { value: string } | undefined;
    return row?.value || DEFAULT_REPORT_RECIPIENT_EMAIL;
  }

  async setReportRecipientEmail(email: string): Promise<void> {
    this.conn()
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(REPORT_RECIPIENT_EMAIL_SETTINGS_KEY, email, nowIso());
  }

  async getReportEnabled(): Promise<boolean> {
    const row = this.conn()
      .prepare("SELECT value FROM app_settings WHERE key = ?")
      .get(REPORT_ENABLED_SETTINGS_KEY) as { value: string } | undefined;
    return row?.value !== "false";
  }

  async setReportEnabled(enabled: boolean): Promise<void> {
    this.conn()
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(REPORT_ENABLED_SETTINGS_KEY, String(enabled), nowIso());
  }

  async getIdleTimeoutMinutes(): Promise<number> {
    const row = this.conn()
      .prepare("SELECT value FROM app_settings WHERE key = ?")
      .get(IDLE_TIMEOUT_MINUTES_SETTINGS_KEY) as { value: string } | undefined;
    const parsed = row?.value ? Number(row.value) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_IDLE_TIMEOUT_MINUTES;
  }

  async setIdleTimeoutMinutes(minutes: number): Promise<void> {
    this.conn()
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(IDLE_TIMEOUT_MINUTES_SETTINGS_KEY, String(minutes), nowIso());
  }

  async getAppSetting(key: string): Promise<string | null> {
    const row = this.conn().prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  async setAppSetting(key: string, value: string): Promise<void> {
    this.conn()
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, nowIso());
  }

  async previewClearData(scope: ClearDataScope): Promise<ClearDataCounts> {
    const { deletedFileStoragePaths, ...counts } = await this.runClearData(scope, true);
    return counts;
  }

  async clearData(scope: ClearDataScope): Promise<ClearDataResult> {
    return this.runClearData(scope, false);
  }

  /**
   * Deletes in dependency order (children before parents -- see the FK
   * layout in migrations/0001_init.sql: only reconciliation_rows/decisions/
   * legacy_comparison_rows/post_import_verification_rows cascade from their
   * direct parent; runs/batches/files relationships do not), scoped by which
   * of ClearDataScope's categories are selected. Run-history deletion happens
   * first so the catalog category's "still referenced?" check below only
   * ever sees rows that survive this same clear -- a catalog file a kept run
   * still points at is never deleted, even if the catalog category is
   * selected; a catalog file whose only reference was a run just deleted in
   * this same call is swept up correctly either way. dryRun runs the
   * identical logic and rolls back instead of committing, so the preview is
   * guaranteed to match what a real run would do.
   */
  private async runClearData(scope: ClearDataScope, dryRun: boolean): Promise<ClearDataResult> {
    const db = this.conn();
    const empty: ClearDataResult = {
      runs: 0,
      batches: 0,
      reconciliationRows: 0,
      decisions: 0,
      legacyComparisons: 0,
      postImportVerifications: 0,
      files: 0,
      totalFileBytes: 0,
      activityLogEntries: 0,
      deletedFileStoragePaths: [],
    };
    if (!scope.runHistory && !scope.catalog && !scope.activityLog) return empty;

    db.exec("BEGIN");
    try {
      let runIds: string[] = [];
      let batchIds: string[] = [];
      let reconciliationRows = 0;
      let decisions = 0;
      let legacyCount = 0;
      let postImportCount = 0;
      const candidateFileIds = new Set<string>();

      if (scope.runHistory) {
        const runRows = (
          scope.runHistoryBeforeDate
            ? db.prepare("SELECT id FROM runs WHERE created_at < ?").all(scope.runHistoryBeforeDate)
            : db.prepare("SELECT id FROM runs").all()
        ) as { id: string }[];
        runIds = runRows.map((r) => r.id);

        if (runIds.length > 0) {
          const runPh = inClause(runIds.length);

          const batchRows = db
            .prepare(
              `SELECT id, update_file_id, rollback_file_id, exception_file_id, reconciliation_file_id
               FROM batches WHERE run_id IN ${runPh}`,
            )
            .all(...runIds) as Record<string, unknown>[];
          batchIds = batchRows.map((b) => b.id as string);
          const batchPh = batchIds.length ? inClause(batchIds.length) : null;

          const runFileRows = db.prepare(`SELECT vendor_file_id, miva_file_id FROM runs WHERE id IN ${runPh}`).all(
            ...runIds,
          ) as { vendor_file_id: string; miva_file_id: string }[];
          const legacyRows = db.prepare(`SELECT legacy_file_id FROM legacy_comparisons WHERE run_id IN ${runPh}`).all(
            ...runIds,
          ) as { legacy_file_id: string | null }[];
          const postImportRows = batchPh
            ? (db.prepare(`SELECT post_import_file_id FROM post_import_verifications WHERE batch_id IN ${batchPh}`).all(
                ...batchIds,
              ) as { post_import_file_id: string | null }[])
            : [];
          legacyCount = legacyRows.length;
          postImportCount = postImportRows.length;

          for (const r of runFileRows) {
            candidateFileIds.add(r.vendor_file_id);
            candidateFileIds.add(r.miva_file_id);
          }
          for (const b of batchRows) {
            for (const col of ["update_file_id", "rollback_file_id", "exception_file_id", "reconciliation_file_id"] as const) {
              const v = b[col] as string | null;
              if (v) candidateFileIds.add(v);
            }
          }
          for (const r of legacyRows) if (r.legacy_file_id) candidateFileIds.add(r.legacy_file_id);
          for (const r of postImportRows) if (r.post_import_file_id) candidateFileIds.add(r.post_import_file_id);

          reconciliationRows = (
            db.prepare(`SELECT COUNT(*) AS c FROM reconciliation_rows WHERE run_id IN ${runPh}`).get(...runIds) as {
              c: number;
            }
          ).c;
          decisions = (
            db.prepare(`SELECT COUNT(*) AS c FROM decisions WHERE run_id IN ${runPh}`).get(...runIds) as { c: number }
          ).c;

          // Children first, then the run itself -- see the ordering note above.
          if (batchPh) {
            db.prepare(
              `DELETE FROM post_import_verification_rows
               WHERE verification_id IN (SELECT id FROM post_import_verifications WHERE batch_id IN ${batchPh})`,
            ).run(...batchIds);
            db.prepare(`DELETE FROM post_import_verifications WHERE batch_id IN ${batchPh}`).run(...batchIds);
          }
          db.prepare(
            `DELETE FROM legacy_comparison_rows
             WHERE legacy_comparison_id IN (SELECT id FROM legacy_comparisons WHERE run_id IN ${runPh})`,
          ).run(...runIds);
          db.prepare(`DELETE FROM legacy_comparisons WHERE run_id IN ${runPh}`).run(...runIds);
          db.prepare(`DELETE FROM decisions WHERE run_id IN ${runPh}`).run(...runIds);
          if (batchPh) {
            db.prepare(`DELETE FROM batches WHERE id IN ${batchPh}`).run(...batchIds);
          }
          db.prepare(`DELETE FROM reconciliation_rows WHERE run_id IN ${runPh}`).run(...runIds);
          db.prepare(`DELETE FROM runs WHERE id IN ${runPh}`).run(...runIds);
        }
      }

      if (scope.catalog) {
        const catalogRows = (
          scope.catalogBeforeDate
            ? db
                .prepare(`SELECT id FROM files WHERE kind IN ('miva_snapshot', 'post_import_snapshot') AND uploaded_at < ?`)
                .all(scope.catalogBeforeDate)
            : db.prepare(`SELECT id FROM files WHERE kind IN ('miva_snapshot', 'post_import_snapshot')`).all()
        ) as { id: string }[];
        for (const r of catalogRows) candidateFileIds.add(r.id);
      }

      // Only drop files nothing still points at -- the same file can be
      // reused across runs via the checksum-dedupe upload flow, and a
      // catalog file selected above may still be referenced by a run that
      // wasn't in this clear's scope (or survived a beforeDate filter).
      const fileIdList = Array.from(candidateFileIds);
      const deletableFileIds: string[] = [];
      for (const fid of fileIdList) {
        const stillReferenced =
          Boolean(db.prepare("SELECT 1 FROM runs WHERE vendor_file_id = ? OR miva_file_id = ? LIMIT 1").get(fid, fid)) ||
          Boolean(
            db
              .prepare(
                "SELECT 1 FROM batches WHERE update_file_id = ? OR rollback_file_id = ? OR exception_file_id = ? OR reconciliation_file_id = ? LIMIT 1",
              )
              .get(fid, fid, fid, fid),
          ) ||
          Boolean(db.prepare("SELECT 1 FROM legacy_comparisons WHERE legacy_file_id = ? LIMIT 1").get(fid)) ||
          Boolean(db.prepare("SELECT 1 FROM post_import_verifications WHERE post_import_file_id = ? LIMIT 1").get(fid));
        if (!stillReferenced) deletableFileIds.push(fid);
      }

      let totalFileBytes = 0;
      let deletedFileStoragePaths: string[] = [];
      if (deletableFileIds.length > 0) {
        const filePh = inClause(deletableFileIds.length);
        const fileRows = db.prepare(`SELECT storage_path, size_bytes FROM files WHERE id IN ${filePh}`).all(
          ...deletableFileIds,
        ) as { storage_path: string; size_bytes: number }[];
        totalFileBytes = fileRows.reduce((sum, f) => sum + (f.size_bytes ?? 0), 0);
        deletedFileStoragePaths = fileRows.map((f) => f.storage_path);
        db.prepare(`DELETE FROM files WHERE id IN ${filePh}`).run(...deletableFileIds);
      }

      let activityLogEntries = 0;
      if (scope.activityLog) {
        activityLogEntries = (db.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as { c: number }).c;
        db.exec("DELETE FROM audit_log");
      }

      const result: ClearDataResult = {
        runs: runIds.length,
        batches: batchIds.length,
        reconciliationRows,
        decisions,
        legacyComparisons: legacyCount,
        postImportVerifications: postImportCount,
        files: deletableFileIds.length,
        totalFileBytes,
        activityLogEntries,
        deletedFileStoragePaths,
      };

      db.exec(dryRun ? "ROLLBACK" : "COMMIT");
      return result;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  async listAuditLog(limit = 200): Promise<AuditLogRecord[]> {
    const rows = this.conn()
      .prepare(
        `SELECT audit_log.*, users.email AS actor_email
         FROM audit_log
         LEFT JOIN users ON users.id = audit_log.actor_id
         ORDER BY audit_log.created_at DESC
         LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map(mapAuditLogRow);
  }

  // ---------- Vendor configs ----------

  async listVendorConfigs(): Promise<VendorConfigRecord[]> {
    const rows = this.conn().prepare("SELECT * FROM vendor_configs ORDER BY vendor_label").all() as Record<
      string,
      unknown
    >[];
    return rows.map(mapVendorConfigRow);
  }

  async findVendorConfigByKey(key: string): Promise<VendorConfigRecord | null> {
    const row = this.conn().prepare("SELECT * FROM vendor_configs WHERE vendor_key = ?").get(key) as
      | Record<string, unknown>
      | undefined;
    return row ? mapVendorConfigRow(row) : null;
  }

  async insertVendorConfig(input: InsertVendorConfigInput): Promise<VendorConfigRecord> {
    const now = nowIso();
    this.conn()
      .prepare(
        `INSERT INTO vendor_configs
          (vendor_key, vendor_label, in_stock_threshold, timezone, brand_allowlist, match_strategy, missing_blocker_code, file_shape, column_mapping, plugin_filename, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.vendorKey,
        input.vendorLabel,
        input.inStockThreshold,
        input.timezone,
        JSON.stringify(input.brandAllowlist),
        input.matchStrategy,
        input.missingBlockerCode ?? null,
        input.fileShape,
        input.columnMapping ? JSON.stringify(input.columnMapping) : null,
        input.pluginFilename ?? null,
        now,
        now,
      );
    const row = this.conn().prepare("SELECT * FROM vendor_configs WHERE vendor_key = ?").get(input.vendorKey) as Record<
      string,
      unknown
    >;
    return mapVendorConfigRow(row);
  }

  async updateVendorConfig(key: string, patch: UpdateVendorConfigPatch): Promise<VendorConfigRecord> {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    if (patch.vendorLabel !== undefined) {
      sets.push("vendor_label = ?");
      params.push(patch.vendorLabel);
    }
    if (patch.inStockThreshold !== undefined) {
      sets.push("in_stock_threshold = ?");
      params.push(patch.inStockThreshold);
    }
    if (patch.timezone !== undefined) {
      sets.push("timezone = ?");
      params.push(patch.timezone);
    }
    if (patch.brandAllowlist !== undefined) {
      sets.push("brand_allowlist = ?");
      params.push(JSON.stringify(patch.brandAllowlist));
    }
    if (patch.matchStrategy !== undefined) {
      sets.push("match_strategy = ?");
      params.push(patch.matchStrategy);
    }
    if (patch.columnMapping !== undefined) {
      sets.push("column_mapping = ?");
      params.push(patch.columnMapping ? JSON.stringify(patch.columnMapping) : null);
    }
    if (patch.discontinuedThreshold !== undefined) {
      sets.push("discontinued_threshold = ?");
      params.push(patch.discontinuedThreshold);
    }
    if (patch.updateAllOnSharedKey !== undefined) {
      sets.push("update_all_on_shared_key = ?");
      params.push(toIntBool(patch.updateAllOnSharedKey));
    }
    if (patch.activeParserVersion !== undefined) {
      sets.push("active_parser_version = ?");
      params.push(patch.activeParserVersion);
    }
    if (patch.isActive !== undefined) {
      sets.push("is_active = ?");
      params.push(toIntBool(patch.isActive));
    }
    sets.push("updated_at = ?");
    params.push(nowIso());
    this.conn()
      .prepare(`UPDATE vendor_configs SET ${sets.join(", ")} WHERE vendor_key = ?`)
      .run(...params, key);
    const row = this.conn().prepare("SELECT * FROM vendor_configs WHERE vendor_key = ?").get(key) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`Vendor config ${key} not found.`);
    return mapVendorConfigRow(row);
  }

  async deactivateVendorConfig(key: string): Promise<void> {
    this.conn()
      .prepare("UPDATE vendor_configs SET is_active = 0, updated_at = ? WHERE vendor_key = ?")
      .run(nowIso(), key);
  }

  // ---------- Vendor discontinued items ----------

  async upsertDiscontinuedItems(
    vendorKey: string,
    items: DiscontinuedItemInput[],
    sourceFileId: string | null,
    source: DiscontinuedItemSource = "list",
  ): Promise<UpsertDiscontinuedItemsResult> {
    const db = this.conn();
    const now = nowIso();
    let added = 0;
    let updated = 0;
    let relisted = 0;
    db.exec("BEGIN");
    try {
      const existing = db.prepare(
        "SELECT revived_at, revived_discontinued_date FROM vendor_discontinued_items WHERE vendor_key = ? AND normalized_upc = ?",
      );
      const upsert = db.prepare(
        `INSERT INTO vendor_discontinued_items
          (vendor_key, normalized_upc, item_no, description, division, category, discontinued_date, source_file_id, created_at, updated_at, source)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT (vendor_key, normalized_upc) DO UPDATE SET
           item_no = excluded.item_no, description = excluded.description, division = excluded.division,
           category = excluded.category, discontinued_date = excluded.discontinued_date,
           source_file_id = excluded.source_file_id, updated_at = excluded.updated_at`,
      );
      const clearRevival = db.prepare(
        "UPDATE vendor_discontinued_items SET revived_at = NULL, revived_by = NULL, revived_discontinued_date = NULL WHERE vendor_key = ? AND normalized_upc = ?",
      );
      for (const item of items) {
        const row = existing.get(vendorKey, item.normalizedUpc) as { revived_at: string | null; revived_discontinued_date: string | null } | undefined;
        if (row) updated++;
        else added++;
        upsert.run(vendorKey, item.normalizedUpc, item.itemNo, item.description, item.division, item.category, item.discontinuedDate, sourceFileId, now, now, source);
        const prior = row ? { revivedAt: row.revived_at, revivedDiscontinuedDate: row.revived_discontinued_date } : undefined;
        if (relistsRevivedItem(prior, item.discontinuedDate)) {
          clearRevival.run(vendorKey, item.normalizedUpc);
          relisted++;
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return { added, updated, relisted };
  }

  private mapDiscontinuedItem(row: Record<string, unknown>): DiscontinuedItemRecord {
    return {
      vendorKey: String(row.vendor_key),
      normalizedUpc: String(row.normalized_upc),
      itemNo: (row.item_no as string | null) ?? null,
      description: (row.description as string | null) ?? null,
      division: (row.division as string | null) ?? null,
      category: (row.category as string | null) ?? null,
      discontinuedDate: (row.discontinued_date as string | null) ?? null,
      sourceFileId: (row.source_file_id as string | null) ?? null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      revivedAt: (row.revived_at as string | null) ?? null,
      revivedBy: (row.revived_by as string | null) ?? null,
      revivedDiscontinuedDate: (row.revived_discontinued_date as string | null) ?? null,
      source: row.source === "vendor_file" ? "vendor_file" : "list",
    };
  }

  async listDiscontinuedItems(vendorKey: string): Promise<DiscontinuedItemRecord[]> {
    const rows = this.conn()
      .prepare("SELECT * FROM vendor_discontinued_items WHERE vendor_key = ? ORDER BY discontinued_date DESC, normalized_upc")
      .all(vendorKey) as Record<string, unknown>[];
    return rows.map((row) => this.mapDiscontinuedItem(row));
  }

  async listDiscontinuedUpcs(vendorKey: string): Promise<string[]> {
    const rows = this.conn()
      .prepare("SELECT normalized_upc FROM vendor_discontinued_items WHERE vendor_key = ? AND revived_at IS NULL")
      .all(vendorKey) as { normalized_upc: string }[];
    return rows.map((r) => r.normalized_upc);
  }

  async listBroughtBackKeys(vendorKey: string): Promise<string[]> {
    const rows = this.conn()
      .prepare("SELECT normalized_upc FROM vendor_discontinued_items WHERE vendor_key = ? AND revived_at IS NOT NULL")
      .all(vendorKey) as { normalized_upc: string }[];
    return rows.map((r) => r.normalized_upc);
  }

  async setDiscontinuedItemRevived(vendorKey: string, normalizedUpc: string, revivedBy: string | null): Promise<DiscontinuedItemRecord | null> {
    const db = this.conn();
    if (revivedBy === null) {
      db.prepare(
        "UPDATE vendor_discontinued_items SET revived_at = NULL, revived_by = NULL, revived_discontinued_date = NULL WHERE vendor_key = ? AND normalized_upc = ?",
      ).run(vendorKey, normalizedUpc);
    } else {
      db.prepare(
        "UPDATE vendor_discontinued_items SET revived_at = ?, revived_by = ?, revived_discontinued_date = discontinued_date WHERE vendor_key = ? AND normalized_upc = ?",
      ).run(nowIso(), revivedBy, vendorKey, normalizedUpc);
    }
    const row = db.prepare("SELECT * FROM vendor_discontinued_items WHERE vendor_key = ? AND normalized_upc = ?").get(vendorKey, normalizedUpc) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapDiscontinuedItem(row) : null;
  }

  // ---------- Email autopilot ----------

  async hasAutopilotMessage(messageId: string): Promise<boolean> {
    return this.conn().prepare("SELECT 1 FROM autopilot_messages WHERE message_id = ?").get(messageId) !== undefined;
  }

  async getAutopilotMessageOutcome(messageId: string): Promise<AutopilotMessageRecord["outcome"] | null> {
    const row = this.conn().prepare("SELECT outcome FROM autopilot_messages WHERE message_id = ?").get(messageId) as { outcome: AutopilotMessageRecord["outcome"] } | undefined;
    return row?.outcome ?? null;
  }

  async insertAutopilotMessage(input: InsertAutopilotMessageInput): Promise<AutopilotMessageRecord | null> {
    const id = randomUUID();
    const result = this.conn()
      .prepare(
        "INSERT OR IGNORE INTO autopilot_messages (id, message_id, sender, subject, outcome, vendor_key, file_id, run_id, details, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        input.messageId,
        input.sender,
        input.subject,
        input.outcome,
        input.vendorKey ?? null,
        input.fileId ?? null,
        input.runId ?? null,
        JSON.stringify(input.details ?? {}),
        nowIso(),
      );
    if (Number(result.changes) === 0) return null;
    const row = this.conn().prepare("SELECT * FROM autopilot_messages WHERE id = ?").get(id) as Record<string, unknown>;
    return mapAutopilotMessageRow(row);
  }

  async listAutopilotMessages(limit = 50): Promise<AutopilotMessageRecord[]> {
    const rows = this.conn()
      .prepare("SELECT * FROM autopilot_messages ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map(mapAutopilotMessageRow);
  }

  async findLatestAutopilotMessageForFile(fileId: string): Promise<AutopilotMessageRecord | null> {
    const row = this.conn()
      .prepare("SELECT * FROM autopilot_messages WHERE file_id = ? AND outcome IN ('REVIEWED','HELD') ORDER BY created_at DESC LIMIT 1")
      .get(fileId) as Record<string, unknown> | undefined;
    return row ? mapAutopilotMessageRow(row) : null;
  }

  // ---------- Catalog views ----------

  async listCatalogViewsVisibleTo(userId: string): Promise<CatalogViewRecord[]> {
    const rows = this.conn()
      .prepare("SELECT * FROM catalog_views WHERE owner_user_id = ? OR is_shared = 1 ORDER BY updated_at DESC")
      .all(userId) as Record<string, unknown>[];
    return rows.flatMap((r) => mapCatalogViewRow(r) ?? []);
  }

  async findCatalogViewById(id: string): Promise<CatalogViewRecord | null> {
    const row = this.conn().prepare("SELECT * FROM catalog_views WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? mapCatalogViewRow(row) : null;
  }

  async insertCatalogView(input: InsertCatalogViewInput): Promise<CatalogViewRecord> {
    const id = randomUUID();
    const now = nowIso();
    this.conn()
      .prepare("INSERT INTO catalog_views (id, name, owner_user_id, is_shared, config, created_at, updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(id, input.name, input.ownerUserId, toIntBool(input.isShared), JSON.stringify(input.config), now, now);
    return (await this.findCatalogViewById(id))!;
  }

  async updateCatalogView(id: string, patch: UpdateCatalogViewPatch): Promise<CatalogViewRecord> {
    const sets: string[] = [];
    const params: (string | number)[] = [];
    if (patch.name !== undefined) {
      sets.push("name = ?");
      params.push(patch.name);
    }
    if (patch.isShared !== undefined) {
      sets.push("is_shared = ?");
      params.push(toIntBool(patch.isShared));
    }
    if (patch.config !== undefined) {
      sets.push("config = ?");
      params.push(JSON.stringify(patch.config));
    }
    sets.push("updated_at = ?");
    params.push(nowIso());
    this.conn().prepare(`UPDATE catalog_views SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
    const updated = await this.findCatalogViewById(id);
    if (!updated) throw new Error(`Catalog view ${id} not found.`);
    return updated;
  }

  async deleteCatalogView(id: string): Promise<void> {
    const db = this.conn();
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM catalog_view_defaults WHERE view_id = ?").run(id);
      db.prepare("DELETE FROM catalog_views WHERE id = ?").run(id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  async getCatalogViewDefault(scope: string): Promise<string | null> {
    const row = this.conn().prepare("SELECT view_id FROM catalog_view_defaults WHERE scope = ?").get(scope) as { view_id: string } | undefined;
    return row?.view_id ?? null;
  }

  async setCatalogViewDefault(scope: string, viewId: string | null): Promise<void> {
    if (viewId === null) {
      this.conn().prepare("DELETE FROM catalog_view_defaults WHERE scope = ?").run(scope);
      return;
    }
    this.conn()
      .prepare("INSERT INTO catalog_view_defaults (scope, view_id) VALUES (?, ?) ON CONFLICT (scope) DO UPDATE SET view_id = excluded.view_id")
      .run(scope, viewId);
  }
}

/** Null when the stored config no longer validates, so one bad row is skipped instead of breaking the whole list. */
function mapCatalogViewRow(row: Record<string, unknown>): CatalogViewRecord | null {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(String(row.config));
  } catch {
    return null;
  }
  const config = parseCatalogViewConfig(parsedJson);
  if (!config) return null;
  return {
    id: String(row.id),
    name: String(row.name),
    ownerUserId: String(row.owner_user_id),
    isShared: Number(row.is_shared) === 1,
    config,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapFileRow(row: Record<string, unknown>): FileRecord {
  return {
    id: row.id as string,
    kind: row.kind as FileKind,
    originalFilename: row.original_filename as string,
    storagePath: row.storage_path as string,
    checksumSha256: row.checksum_sha256 as string,
    sizeBytes: Number(row.size_bytes),
    rowCount: row.row_count === null || row.row_count === undefined ? null : Number(row.row_count),
    uploadedAt: row.uploaded_at as string,
    vendorKey: (row.vendor_key as string | null) ?? null,
    sourceSite: (row.source_site as "development" | "live" | null) ?? null,
    parserVersion: (row.parser_version as string | null) ?? null,
    uploadedBy: (row.uploaded_by as string | null) ?? null,
  };
}

function mapVendorConfigRow(row: Record<string, unknown>): VendorConfigRecord {
  return {
    vendorKey: row.vendor_key as string,
    vendorLabel: row.vendor_label as string,
    inStockThreshold: Number(row.in_stock_threshold),
    timezone: row.timezone as string,
    brandAllowlist: JSON.parse((row.brand_allowlist as string) ?? "[]"),
    matchStrategy: row.match_strategy as VendorConfigRecord["matchStrategy"],
    missingBlockerCode: (row.missing_blocker_code as VendorConfigRecord["missingBlockerCode"]) ?? null,
    discontinuedThreshold: row.discontinued_threshold === null || row.discontinued_threshold === undefined ? null : Number(row.discontinued_threshold),
    updateAllOnSharedKey: fromIntBool(row.update_all_on_shared_key),
    fileShape: row.file_shape as VendorConfigRecord["fileShape"],
    columnMapping: row.column_mapping ? JSON.parse(row.column_mapping as string) : null,
    pluginFilename: (row.plugin_filename as string | null) ?? null,
    activeParserVersion: (row.active_parser_version as string | null) ?? null,
    isActive: fromIntBool(row.is_active),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function mapAuditLogRow(row: Record<string, unknown>): AuditLogRecord {
  return {
    id: row.id as string,
    actorId: (row.actor_id as string | null) ?? null,
    actorEmail: (row.actor_email as string | null) ?? null,
    action: row.action as string,
    entityType: row.entity_type as string,
    entityId: (row.entity_id as string | null) ?? null,
    details: JSON.parse((row.details as string) ?? "{}"),
    createdAt: row.created_at as string,
  };
}

function mapRunRow(row: Record<string, unknown>): RunRecord {
  return {
    id: row.id as string,
    vendorFileId: row.vendor_file_id as string,
    mivaFileId: row.miva_file_id as string,
    ruleId: row.rule_id as string,
    ruleConfigHash: row.rule_config_hash as string,
    runDate: row.run_date as string,
    status: row.status as RunStatus,
    failureReason: (row.failure_reason as string | null) ?? null,
    createdAt: row.created_at as string,
    closedAt: (row.closed_at as string | null) ?? null,
    parserVersion: (row.parser_version as string | null) ?? null,
    createdBy: (row.created_by as string | null) ?? null,
  };
}

function mapBatchRow(row: Record<string, unknown>): BatchRecord {
  return {
    id: row.id as string,
    runId: row.run_id as string,
    updateFileId: (row.update_file_id as string) ?? null,
    rollbackFileId: (row.rollback_file_id as string) ?? null,
    exceptionFileId: (row.exception_file_id as string) ?? null,
    reconciliationFileId: (row.reconciliation_file_id as string) ?? null,
    importStatus: row.import_status as string,
    createdAt: row.created_at as string,
    rolledBackAt: (row.rolled_back_at as string) ?? null,
    createdBy: (row.created_by as string | null) ?? null,
  };
}

function mapReviewRowView(row: Record<string, unknown>): ReviewRowView {
  const current = JSON.parse(row.current_values as string) as Partial<ManagedValues>;
  const proposed = JSON.parse(row.proposed_values as string) as Partial<ManagedValues>;
  const reconRow: ReconciliationRowRecord = {
    id: row.id as string,
    runId: row.run_id as string,
    sourceRowNumber: row.source_row_number === null ? null : Number(row.source_row_number),
    itemNo: (row.item_no as string) ?? null,
    rawUpc: (row.raw_upc as string) ?? null,
    normalizedUpc: (row.normalized_upc as string) ?? null,
    description: (row.description as string) ?? null,
    productCode: (row.product_code as string) ?? null,
    matchOutcome: row.match_outcome as ReconciliationRow["matchOutcome"],
    reviewClass: row.review_class as ReconciliationRow["reviewClass"],
    warningCodes: JSON.parse((row.warning_codes as string) ?? "[]"),
    blockerCodes: JSON.parse((row.blocker_codes as string) ?? "[]"),
    totalQtyRaw: (row.total_qty_raw as string) ?? null,
    expectedDate: (row.expected_date as string) ?? null,
    expectedDateSources: JSON.parse((row.expected_date_sources as string) ?? "[]") as WarehouseCode[],
    current,
    proposed,
    changed: fromIntBool(row.changed),
    isEligibleForApproval: fromIntBool(row.is_eligible_for_approval),
    productPhase: (row.product_phase as string | null) ?? null,
    skuSiblings: row.sku_siblings ? (JSON.parse(row.sku_siblings as string) as ReconciliationRow["skuSiblings"]) : null,
    standingApproval: row.standing_approval ? (JSON.parse(row.standing_approval as string) as ReconciliationRow["standingApproval"]) : null,
  };
  const decision: DecisionRecord = {
    id: row.decision_id as string,
    reconciliationRowId: row.id as string,
    runId: row.run_id as string,
    status: row.decision_status as DecisionRecord["status"],
    warningsAtDecision: JSON.parse((row.warnings_at_decision as string) ?? "[]"),
    decidedAt: (row.decided_at as string) ?? null,
    batchId: (row.batch_id as string) ?? null,
    locked: fromIntBool(row.locked),
    standingApprovalId: (row.standing_approval_id as string | null) ?? null,
  };
  return { row: reconRow, decision };
}

function mapAutopilotMessageRow(row: Record<string, unknown>): AutopilotMessageRecord {
  let details: Record<string, unknown> = {};
  try {
    details = JSON.parse(String(row.details ?? "{}")) as Record<string, unknown>;
  } catch {
    details = {};
  }
  return {
    id: row.id as string,
    messageId: row.message_id as string,
    sender: (row.sender as string | null) ?? null,
    subject: (row.subject as string | null) ?? null,
    outcome: row.outcome as AutopilotMessageRecord["outcome"],
    vendorKey: (row.vendor_key as string | null) ?? null,
    fileId: (row.file_id as string | null) ?? null,
    runId: (row.run_id as string | null) ?? null,
    details,
    createdAt: row.created_at as string,
  };
}
