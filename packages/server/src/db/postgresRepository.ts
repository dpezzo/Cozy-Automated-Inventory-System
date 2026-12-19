import { Pool } from "pg";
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

const DATA_SIZE_ALERT_SETTINGS_KEY = "data_size_alert_thresholds";
const MIVA_ACTIVE_SITE_SETTINGS_KEY = "miva_active_site";
const DEV_RESET_REFERENCE_FILE_SETTINGS_KEY = "dev_reset_reference_file_id";
const REPORT_RECIPIENT_EMAIL_SETTINGS_KEY = "report_recipient_email";
const REPORT_ENABLED_SETTINGS_KEY = "report_enabled";
const DEFAULT_REPORT_RECIPIENT_EMAIL = "dev@delutti.com";
const IDLE_TIMEOUT_MINUTES_SETTINGS_KEY = "idle_timeout_minutes";
const DEFAULT_IDLE_TIMEOUT_MINUTES = 30;

/**
 * Optional PostgreSQL/Docker persistence path. Implements the same
 * Repository contract as SqliteRepository (the default, native path) so
 * neither the domain services nor the reconciliation rules know or care
 * which backend is active.
 */
export class PostgresRepository implements Repository {
  private pool: Pool | null = null;

  async init(): Promise<void> {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL environment variable is required for DB_DRIVER=postgres.");
    this.pool = new Pool({ connectionString });
    await this.pool.query("SELECT 1");
  }

  async close(): Promise<void> {
    await this.pool?.end();
    this.pool = null;
  }

  /** Exposed for express-session's connect-pg-simple store, which needs a raw pool. */
  getPool(): Pool {
    if (!this.pool) throw new Error("PostgresRepository.init() must be called before use.");
    return this.pool;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const { rows } = await this.getPool().query("SELECT * FROM users WHERE email = $1", [email.toLowerCase().trim()]);
    if (rows.length === 0) return null;
    return mapUserRow(rows[0]);
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const { rows } = await this.getPool().query("SELECT * FROM users WHERE id = $1", [id]);
    if (rows.length === 0) return null;
    return mapUserRow(rows[0]);
  }

  async findUserByGoogleId(googleId: string): Promise<UserRecord | null> {
    const { rows } = await this.getPool().query("SELECT * FROM users WHERE google_id = $1", [googleId]);
    if (rows.length === 0) return null;
    return mapUserRow(rows[0]);
  }

  async upsertUser(email: string, passwordHash: string): Promise<UserRecord> {
    const normalized = email.toLowerCase().trim();
    const { rows } = await this.getPool().query(
      `INSERT INTO users (email, password_hash) VALUES ($1, $2)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash
       RETURNING *`,
      [normalized, passwordHash],
    );
    return mapUserRow(rows[0]);
  }

  async listUsers(): Promise<UserRecord[]> {
    const { rows } = await this.getPool().query("SELECT * FROM users ORDER BY email");
    return rows.map(mapUserRow);
  }

  async createUser(input: CreateUserInput): Promise<UserRecord> {
    const normalized = input.email.toLowerCase().trim();
    const { rows } = await this.getPool().query(
      `INSERT INTO users (email, password_hash, google_id, role, display_name)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [normalized, input.passwordHash ?? PASSWORD_HASH_SENTINEL, input.googleId ?? null, input.role, input.displayName ?? null],
    );
    return mapUserRow(rows[0]);
  }

  async updateUser(id: string, patch: UpdateUserPatch): Promise<UserRecord> {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.email !== undefined) {
      params.push(patch.email);
      sets.push(`email = $${params.length}`);
    }
    if (patch.role !== undefined) {
      params.push(patch.role);
      sets.push(`role = $${params.length}`);
    }
    if (patch.isActive !== undefined) {
      params.push(patch.isActive);
      sets.push(`is_active = $${params.length}`);
    }
    if (patch.displayName !== undefined) {
      params.push(patch.displayName);
      sets.push(`display_name = $${params.length}`);
    }
    if (patch.googleId !== undefined) {
      params.push(patch.googleId);
      sets.push(`google_id = $${params.length}`);
    }
    if (patch.passwordHash !== undefined) {
      params.push(patch.passwordHash ?? PASSWORD_HASH_SENTINEL);
      sets.push(`password_hash = $${params.length}`);
    }
    if (patch.isFinalApprover !== undefined) {
      params.push(patch.isFinalApprover);
      sets.push(`is_final_approver = $${params.length}`);
    }
    if (sets.length === 0) {
      const existing = await this.findUserById(id);
      if (!existing) throw new Error(`User ${id} not found.`);
      return existing;
    }
    params.push(id);
    const { rows } = await this.getPool().query(
      `UPDATE users SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`,
      params,
    );
    if (rows.length === 0) throw new Error(`User ${id} not found.`);
    return mapUserRow(rows[0]);
  }

  async deleteUser(id: string): Promise<void> {
    await this.getPool().query("UPDATE users SET is_active = false WHERE id = $1", [id]);
  }

  async insertFile(input: InsertFileInput): Promise<FileRecord> {
    const { rows } = await this.getPool().query(
      `INSERT INTO files (kind, original_filename, storage_path, checksum_sha256, size_bytes, row_count, uploaded_by, vendor_key, source_site, parser_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, kind, original_filename, storage_path, checksum_sha256, size_bytes, row_count, uploaded_at, vendor_key, source_site, parser_version`,
      [
        input.kind,
        input.originalFilename,
        input.storagePath,
        input.checksumSha256,
        input.sizeBytes,
        input.rowCount ?? null,
        input.uploadedBy,
        input.vendorKey ?? null,
        input.sourceSite ?? null,
        input.parserVersion ?? null,
      ],
    );
    return mapFileRow(rows[0]);
  }

  async findFileByChecksum(kind: FileKind, checksum: string): Promise<FileRecord | null> {
    const { rows } = await this.getPool().query(
      "SELECT * FROM files WHERE kind = $1 AND checksum_sha256 = $2 ORDER BY uploaded_at DESC LIMIT 1",
      [kind, checksum],
    );
    if (rows.length === 0) return null;
    return mapFileRow(rows[0]);
  }

  async findFileById(id: string): Promise<FileRecord | null> {
    const { rows } = await this.getPool().query("SELECT * FROM files WHERE id = $1", [id]);
    if (rows.length === 0) return null;
    return mapFileRow(rows[0]);
  }

  async listFiles(kind?: FileKind, since?: string): Promise<FileRecord[]> {
    const where: string[] = [];
    const args: string[] = [];
    if (kind) {
      args.push(kind);
      where.push(`kind = $${args.length}`);
    }
    if (since) {
      args.push(since);
      where.push(`uploaded_at >= $${args.length}`);
    }
    const sql = `SELECT * FROM files${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY uploaded_at DESC LIMIT ${since ? 1000 : 50}`;
    const { rows } = await this.getPool().query(sql, args);
    return rows.map(mapFileRow);
  }

  async insertRun(input: InsertRunInput): Promise<RunRecord> {
    const { rows } = await this.getPool().query(
      `INSERT INTO runs (vendor_file_id, miva_file_id, rule_id, rule_config_hash, run_date, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [input.vendorFileId, input.mivaFileId, input.ruleId, input.ruleConfigHash, input.runDate, input.status, input.createdBy],
    );
    return mapRunRow(rows[0]);
  }

  async updateRunStatus(runId: string, status: RunStatus, failureReason?: string): Promise<void> {
    await this.getPool().query("UPDATE runs SET status = $2, failure_reason = $3 WHERE id = $1", [
      runId,
      status,
      failureReason ?? null,
    ]);
  }

  async setRunRuleInfo(runId: string, ruleId: string, ruleConfigHash: string): Promise<void> {
    await this.getPool().query("UPDATE runs SET rule_id = $2, rule_config_hash = $3 WHERE id = $1", [
      runId,
      ruleId,
      ruleConfigHash,
    ]);
  }

  async findRunById(id: string): Promise<RunRecord | null> {
    const { rows } = await this.getPool().query(
      "SELECT r.*, f.parser_version AS parser_version FROM runs r LEFT JOIN files f ON f.id = r.vendor_file_id WHERE r.id = $1",
      [id],
    );
    if (rows.length === 0) return null;
    return mapRunRow(rows[0]);
  }

  async listRuns(): Promise<RunRecord[]> {
    const { rows } = await this.getPool().query(
      "SELECT r.*, f.parser_version AS parser_version FROM runs r LEFT JOIN files f ON f.id = r.vendor_file_id ORDER BY r.created_at DESC LIMIT 50",
    );
    return rows.map(mapRunRow);
  }

  async insertReconciliationRows(runId: string, rows: ReconciliationRow[]): Promise<void> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      for (const r of rows) {
        const { rows: resultRows } = await client.query(
          `INSERT INTO reconciliation_rows
            (run_id, source_row_number, item_no, raw_upc, normalized_upc, description, product_code,
             match_outcome, review_class, warning_codes, blocker_codes, total_qty_raw,
             expected_date, expected_date_sources, current_values, proposed_values, changed, is_eligible_for_approval, product_phase, sku_siblings, standing_approval)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
           RETURNING id`,
          [
            runId,
            r.sourceRowNumber,
            r.itemNo,
            r.rawUpc,
            r.normalizedUpc,
            r.description,
            r.productCode,
            r.matchOutcome,
            r.reviewClass,
            r.warningCodes,
            r.blockerCodes,
            r.totalQtyRaw,
            r.expectedDate,
            r.expectedDateSources,
            JSON.stringify(r.current),
            JSON.stringify(r.proposed),
            r.changed,
            r.isEligibleForApproval,
            r.productPhase ?? null,
            r.skuSiblings ? JSON.stringify(r.skuSiblings) : null,
            r.standingApproval ? JSON.stringify(r.standingApproval) : null,
          ],
        );
        const id = resultRows[0].id as string;
        await client.query("INSERT INTO decisions (reconciliation_row_id, run_id, status) VALUES ($1, $2, 'PENDING')", [
          id,
          runId,
        ]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async listRunRows(runId: string, filter: RowFilter = {}): Promise<ReviewRowView[]> {
    const clauses: string[] = ["rr.run_id = $1"];
    const params: unknown[] = [runId];

    if (filter.reviewClass && filter.reviewClass.length > 0) {
      params.push(filter.reviewClass);
      clauses.push(`rr.review_class = ANY($${params.length})`);
    }
    if (filter.changed !== undefined) {
      params.push(filter.changed);
      clauses.push(`rr.changed = $${params.length}`);
    }
    if (filter.decisionStatus && filter.decisionStatus.length > 0) {
      params.push(filter.decisionStatus);
      clauses.push(`d.status = ANY($${params.length})`);
    }
    if (filter.matchOutcome && filter.matchOutcome.length > 0) {
      params.push(filter.matchOutcome);
      clauses.push(`rr.match_outcome = ANY($${params.length})`);
    }
    if (filter.search) {
      params.push(`%${filter.search.toLowerCase()}%`);
      clauses.push(
        `(LOWER(COALESCE(rr.item_no, '')) LIKE $${params.length} OR LOWER(COALESCE(rr.product_code, '')) LIKE $${params.length} OR LOWER(COALESCE(rr.raw_upc, '')) LIKE $${params.length})`,
      );
    }

    const { rows } = await this.getPool().query(
      `SELECT rr.*, d.id AS decision_id, d.status AS decision_status, d.warnings_at_decision, d.decided_at, d.batch_id, d.locked, d.standing_approval_id
       FROM reconciliation_rows rr
       JOIN decisions d ON d.reconciliation_row_id = rr.id
       WHERE ${clauses.join(" AND ")}
       ORDER BY rr.source_row_number NULLS LAST, rr.product_code`,
      params,
    );

    return rows.map(mapReviewRowView);
  }

  async getRunRow(runId: string, rowId: string): Promise<ReviewRowView | null> {
    const { rows } = await this.getPool().query(
      `SELECT rr.*, d.id AS decision_id, d.status AS decision_status, d.warnings_at_decision, d.decided_at, d.batch_id, d.locked, d.standing_approval_id
       FROM reconciliation_rows rr
       JOIN decisions d ON d.reconciliation_row_id = rr.id
       WHERE rr.run_id = $1 AND rr.id = $2`,
      [runId, rowId],
    );
    if (rows.length === 0) return null;
    return mapReviewRowView(rows[0]);
  }

  async getRowsByIds(runId: string, ids: string[]): Promise<ReviewRowView[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.getPool().query(
      `SELECT rr.*, d.id AS decision_id, d.status AS decision_status, d.warnings_at_decision, d.decided_at, d.batch_id, d.locked, d.standing_approval_id
       FROM reconciliation_rows rr
       JOIN decisions d ON d.reconciliation_row_id = rr.id
       WHERE rr.run_id = $1 AND rr.id = ANY($2)`,
      [runId, ids],
    );
    return rows.map(mapReviewRowView);
  }

  async setDecision(
    reconciliationRowId: string,
    status: DecisionRecord["status"],
    warningsAtDecision: string[],
    decidedBy: string,
    standingApprovalId: string | null = null,
  ): Promise<void> {
    await this.getPool().query(
      `UPDATE decisions
       SET status = $2, warnings_at_decision = $3, decided_by = $4, decided_at = now(), standing_approval_id = $5
       WHERE reconciliation_row_id = $1 AND locked = false`,
      [reconciliationRowId, status, warningsAtDecision, decidedBy, standingApprovalId],
    );
  }

  async listStandingApprovals(): Promise<StandingApprovalRecord[]> {
    const { rows } = await this.getPool().query(
      `SELECT sa.*, COALESCE(u.display_name, u.email) AS created_by_name
       FROM standing_approvals sa LEFT JOIN users u ON u.id = sa.created_by
       ORDER BY sa.created_at DESC`,
    );
    return rows.map(mapStandingApprovalRow);
  }

  async insertStandingApproval(input: InsertStandingApprovalInput): Promise<StandingApprovalRecord> {
    const client = await this.getPool().connect();
    let id: string;
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE standing_approvals SET revoked_at = now(), revoked_by = $4
         WHERE vendor_key = $1 AND scope = $2 AND group_key = $3 AND revoked_at IS NULL`,
        [input.vendorKey, input.scope, input.groupKey, input.createdBy],
      );
      const { rows } = await client.query(
        `INSERT INTO standing_approvals (vendor_key, scope, group_key, fingerprint, summary, source_run_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [input.vendorKey, input.scope, input.groupKey, input.fingerprint, input.summary, input.sourceRunId, input.createdBy],
      );
      id = rows[0].id as string;
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    return (await this.listStandingApprovals()).find((a) => a.id === id)!;
  }

  async revokeStandingApproval(id: string, revokedBy: string): Promise<StandingApprovalRecord | null> {
    await this.getPool().query(
      "UPDATE standing_approvals SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL",
      [id, revokedBy],
    );
    return (await this.listStandingApprovals()).find((a) => a.id === id) ?? null;
  }

  async lockDecisionsForBatch(reconciliationRowIds: string[], batchId: string): Promise<void> {
    if (reconciliationRowIds.length === 0) return;
    await this.getPool().query(`UPDATE decisions SET locked = true, batch_id = $2 WHERE reconciliation_row_id = ANY($1)`, [
      reconciliationRowIds,
      batchId,
    ]);
  }

  async insertBatch(input: InsertBatchInput): Promise<BatchRecord> {
    const { rows } = await this.getPool().query(
      `INSERT INTO batches (run_id, update_file_id, rollback_file_id, exception_file_id, reconciliation_file_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [input.runId, input.updateFileId, input.rollbackFileId, input.exceptionFileId, input.reconciliationFileId, input.createdBy],
    );
    return mapBatchRow(rows[0]);
  }

  async findBatchById(id: string): Promise<BatchRecord | null> {
    const { rows } = await this.getPool().query("SELECT * FROM batches WHERE id = $1", [id]);
    if (rows.length === 0) return null;
    return mapBatchRow(rows[0]);
  }

  async listBatchesForRun(runId: string): Promise<BatchRecord[]> {
    const { rows } = await this.getPool().query("SELECT * FROM batches WHERE run_id = $1 ORDER BY created_at DESC", [runId]);
    return rows.map(mapBatchRow);
  }

  async listAllBatches(): Promise<BatchRecord[]> {
    const { rows } = await this.getPool().query("SELECT * FROM batches ORDER BY created_at DESC LIMIT 50");
    return rows.map(mapBatchRow);
  }

  async updateBatchImportStatus(batchId: string, status: string): Promise<void> {
    await this.getPool().query("UPDATE batches SET import_status = $2 WHERE id = $1", [batchId, status]);
  }

  async markBatchRolledBack(batchId: string): Promise<void> {
    await this.getPool().query("UPDATE batches SET rolled_back_at = now() WHERE id = $1", [batchId]);
  }

  async insertLegacyComparison(
    runId: string,
    legacyFileId: string,
    createdBy: string,
    results: LegacyComparisonRowInput[],
  ): Promise<string> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        "INSERT INTO legacy_comparisons (run_id, legacy_file_id, created_by) VALUES ($1,$2,$3) RETURNING id",
        [runId, legacyFileId, createdBy],
      );
      const comparisonId = rows[0].id as string;
      for (const r of results) {
        await client.query(
          `INSERT INTO legacy_comparison_rows (legacy_comparison_id, source_row_number, product_code, item_no, raw_upc, item_name, comparison_class, deviation_id, note, our_values, legacy_values, miva_values)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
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
          ],
        );
      }
      await client.query("COMMIT");
      return comparisonId;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getLegacyComparisonRows(comparisonId: string): Promise<Record<string, unknown>[]> {
    const { rows } = await this.getPool().query(
      "SELECT * FROM legacy_comparison_rows WHERE legacy_comparison_id = $1 ORDER BY source_row_number NULLS LAST, product_code",
      [comparisonId],
    );
    return rows;
  }

  async listLegacyComparisonsForRun(runId: string): Promise<Record<string, unknown>[]> {
    const { rows } = await this.getPool().query(
      "SELECT * FROM legacy_comparisons WHERE run_id = $1 ORDER BY created_at DESC",
      [runId],
    );
    return rows;
  }

  async insertPostImportVerification(
    batchId: string,
    postImportFileId: string,
    createdBy: string,
    results: PostImportVerificationRowInput[],
  ): Promise<string> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        "INSERT INTO post_import_verifications (batch_id, post_import_file_id, created_by) VALUES ($1,$2,$3) RETURNING id",
        [batchId, postImportFileId, createdBy],
      );
      const verificationId = rows[0].id as string;
      for (const r of results) {
        await client.query(
          "INSERT INTO post_import_verification_rows (verification_id, product_code, result, reason) VALUES ($1,$2,$3,$4)",
          [verificationId, r.productCode, r.result, r.reason],
        );
      }
      const anyFail = results.some((r) => r.result === "FAIL");
      await client.query("UPDATE batches SET import_status = $2 WHERE id = $1", [
        batchId,
        anyFail ? "VERIFICATION_FAILED" : "VERIFIED",
      ]);
      await client.query("COMMIT");
      return verificationId;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getPostImportVerificationRows(verificationId: string): Promise<Record<string, unknown>[]> {
    const { rows } = await this.getPool().query(
      "SELECT * FROM post_import_verification_rows WHERE verification_id = $1 ORDER BY product_code",
      [verificationId],
    );
    return rows;
  }

  async listPostImportVerificationsForBatch(batchId: string): Promise<Record<string, unknown>[]> {
    const { rows } = await this.getPool().query(
      "SELECT * FROM post_import_verifications WHERE batch_id = $1 ORDER BY created_at DESC",
      [batchId],
    );
    return rows;
  }

  async insertAuditLog(input: AuditLogInput): Promise<void> {
    // entity_id is a UUID column. A caller passing anything else (a vendor key, say) would otherwise fail the whole request after its
    // real work already succeeded, so keep the value in details instead and log the entry without an entity id.
    const isUuid = input.entityId !== null && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.entityId);
    const entityId = isUuid ? input.entityId : null;
    const details = input.entityId !== null && !isUuid ? { ...input.details, entityRef: input.entityId } : (input.details ?? {});
    await this.getPool().query(
      "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, details) VALUES ($1,$2,$3,$4,$5)",
      [input.actorId, input.action, input.entityType, entityId, JSON.stringify(details)],
    );
  }

  async getDataStats(): Promise<DataStats> {
    const {
      rows: [{ c: reconciliationRows }],
    } = await this.getPool().query("SELECT COUNT(*)::int AS c FROM reconciliation_rows");
    const {
      rows: [{ b: totalFileBytes }],
    } = await this.getPool().query("SELECT COALESCE(SUM(size_bytes), 0)::bigint AS b FROM files");
    const thresholds = await this.readDataSizeAlertThresholds();
    return { reconciliationRows, totalFileBytes: Number(totalFileBytes), thresholds };
  }

  private async readDataSizeAlertThresholds(): Promise<DataSizeAlertThresholds> {
    const { rows } = await this.getPool().query("SELECT value FROM app_settings WHERE key = $1", [
      DATA_SIZE_ALERT_SETTINGS_KEY,
    ]);
    if (rows.length === 0) return DEFAULT_DATA_SIZE_ALERT_THRESHOLDS;
    try {
      return { ...DEFAULT_DATA_SIZE_ALERT_THRESHOLDS, ...JSON.parse(rows[0].value) };
    } catch {
      return DEFAULT_DATA_SIZE_ALERT_THRESHOLDS;
    }
  }

  async setDataSizeAlertThresholds(thresholds: DataSizeAlertThresholds): Promise<void> {
    await this.getPool().query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [DATA_SIZE_ALERT_SETTINGS_KEY, JSON.stringify(thresholds)],
    );
  }

  async resetDataSizeAlertThresholds(): Promise<void> {
    await this.getPool().query("DELETE FROM app_settings WHERE key = $1", [DATA_SIZE_ALERT_SETTINGS_KEY]);
  }

  async getMivaActiveSite(): Promise<MivaActiveSite> {
    const { rows } = await this.getPool().query("SELECT value FROM app_settings WHERE key = $1", [
      MIVA_ACTIVE_SITE_SETTINGS_KEY,
    ]);
    return rows[0]?.value === "live" ? "live" : "development";
  }

  async setMivaActiveSite(site: MivaActiveSite): Promise<void> {
    await this.getPool().query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [MIVA_ACTIVE_SITE_SETTINGS_KEY, site],
    );
  }

  async getDevResetReferenceFileId(): Promise<string | null> {
    const { rows } = await this.getPool().query("SELECT value FROM app_settings WHERE key = $1", [
      DEV_RESET_REFERENCE_FILE_SETTINGS_KEY,
    ]);
    return rows[0]?.value ?? null;
  }

  async setDevResetReferenceFileId(fileId: string): Promise<void> {
    await this.getPool().query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [DEV_RESET_REFERENCE_FILE_SETTINGS_KEY, fileId],
    );
  }

  async getReportRecipientEmail(): Promise<string> {
    const { rows } = await this.getPool().query("SELECT value FROM app_settings WHERE key = $1", [
      REPORT_RECIPIENT_EMAIL_SETTINGS_KEY,
    ]);
    return rows[0]?.value || DEFAULT_REPORT_RECIPIENT_EMAIL;
  }

  async setReportRecipientEmail(email: string): Promise<void> {
    await this.getPool().query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [REPORT_RECIPIENT_EMAIL_SETTINGS_KEY, email],
    );
  }

  async getReportEnabled(): Promise<boolean> {
    const { rows } = await this.getPool().query("SELECT value FROM app_settings WHERE key = $1", [
      REPORT_ENABLED_SETTINGS_KEY,
    ]);
    return rows[0]?.value !== "false";
  }

  async setReportEnabled(enabled: boolean): Promise<void> {
    await this.getPool().query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [REPORT_ENABLED_SETTINGS_KEY, String(enabled)],
    );
  }

  async getIdleTimeoutMinutes(): Promise<number> {
    const { rows } = await this.getPool().query("SELECT value FROM app_settings WHERE key = $1", [
      IDLE_TIMEOUT_MINUTES_SETTINGS_KEY,
    ]);
    const parsed = rows[0]?.value ? Number(rows[0].value) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_IDLE_TIMEOUT_MINUTES;
  }

  async setIdleTimeoutMinutes(minutes: number): Promise<void> {
    await this.getPool().query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [IDLE_TIMEOUT_MINUTES_SETTINGS_KEY, String(minutes)],
    );
  }

  async getAppSetting(key: string): Promise<string | null> {
    const { rows } = await this.getPool().query("SELECT value FROM app_settings WHERE key = $1", [key]);
    return rows[0]?.value ?? null;
  }

  async setAppSetting(key: string, value: string): Promise<void> {
    await this.getPool().query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, value],
    );
  }

  async previewClearData(scope: ClearDataScope): Promise<ClearDataCounts> {
    const { deletedFileStoragePaths, ...counts } = await this.runClearData(scope, true);
    return counts;
  }

  async clearData(scope: ClearDataScope): Promise<ClearDataResult> {
    return this.runClearData(scope, false);
  }

  /** Same deletion-order, scope handling, and "is this file still referenced elsewhere" logic as SqliteRepository -- see the comment there. */
  private async runClearData(scope: ClearDataScope, dryRun: boolean): Promise<ClearDataResult> {
    const client = await this.getPool().connect();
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
    if (!scope.runHistory && !scope.catalog && !scope.activityLog) {
      client.release();
      return empty;
    }
    try {
      await client.query("BEGIN");

      let runIds: string[] = [];
      let batchIds: string[] = [];
      let reconciliationRows = 0;
      let decisions = 0;
      let legacyCount = 0;
      let postImportCount = 0;
      const candidateFileIds = new Set<string>();

      if (scope.runHistory) {
        const { rows: runRows } = scope.runHistoryBeforeDate
          ? await client.query("SELECT id FROM runs WHERE created_at < $1", [scope.runHistoryBeforeDate])
          : await client.query("SELECT id FROM runs");
        runIds = runRows.map((r) => r.id);

        if (runIds.length > 0) {
          const { rows: batchRows } = await client.query(
            `SELECT id, update_file_id, rollback_file_id, exception_file_id, reconciliation_file_id
             FROM batches WHERE run_id = ANY($1)`,
            [runIds],
          );
          batchIds = batchRows.map((b) => b.id);

          const { rows: runFileRows } = await client.query(
            "SELECT vendor_file_id, miva_file_id FROM runs WHERE id = ANY($1)",
            [runIds],
          );
          const { rows: legacyRows } = await client.query(
            "SELECT legacy_file_id FROM legacy_comparisons WHERE run_id = ANY($1)",
            [runIds],
          );
          const { rows: postImportRows } = batchIds.length
            ? await client.query("SELECT post_import_file_id FROM post_import_verifications WHERE batch_id = ANY($1)", [
                batchIds,
              ])
            : { rows: [] as { post_import_file_id: string | null }[] };
          legacyCount = legacyRows.length;
          postImportCount = postImportRows.length;

          for (const r of runFileRows) {
            candidateFileIds.add(r.vendor_file_id);
            candidateFileIds.add(r.miva_file_id);
          }
          for (const b of batchRows) {
            for (const col of ["update_file_id", "rollback_file_id", "exception_file_id", "reconciliation_file_id"]) {
              if (b[col]) candidateFileIds.add(b[col]);
            }
          }
          for (const r of legacyRows) if (r.legacy_file_id) candidateFileIds.add(r.legacy_file_id);
          for (const r of postImportRows) if (r.post_import_file_id) candidateFileIds.add(r.post_import_file_id);

          const {
            rows: [{ c: rr }],
          } = await client.query("SELECT COUNT(*)::int AS c FROM reconciliation_rows WHERE run_id = ANY($1)", [runIds]);
          reconciliationRows = rr;
          const {
            rows: [{ c: dc }],
          } = await client.query("SELECT COUNT(*)::int AS c FROM decisions WHERE run_id = ANY($1)", [runIds]);
          decisions = dc;

          // Children first, then the run itself -- runs/batches/files relationships
          // have no ON DELETE CASCADE (see migrations/0001_init.sql), only the
          // direct child tables (reconciliation_rows/decisions/legacy_comparison_rows/
          // post_import_verification_rows) do.
          if (batchIds.length > 0) {
            await client.query(
              `DELETE FROM post_import_verification_rows
               WHERE verification_id IN (SELECT id FROM post_import_verifications WHERE batch_id = ANY($1))`,
              [batchIds],
            );
            await client.query("DELETE FROM post_import_verifications WHERE batch_id = ANY($1)", [batchIds]);
          }
          await client.query(
            `DELETE FROM legacy_comparison_rows
             WHERE legacy_comparison_id IN (SELECT id FROM legacy_comparisons WHERE run_id = ANY($1))`,
            [runIds],
          );
          await client.query("DELETE FROM legacy_comparisons WHERE run_id = ANY($1)", [runIds]);
          await client.query("DELETE FROM decisions WHERE run_id = ANY($1)", [runIds]);
          if (batchIds.length > 0) {
            await client.query("DELETE FROM batches WHERE id = ANY($1)", [batchIds]);
          }
          await client.query("DELETE FROM reconciliation_rows WHERE run_id = ANY($1)", [runIds]);
          await client.query("DELETE FROM runs WHERE id = ANY($1)", [runIds]);
        }
      }

      if (scope.catalog) {
        const { rows: catalogRows } = scope.catalogBeforeDate
          ? await client.query(
              "SELECT id FROM files WHERE kind IN ('miva_snapshot', 'post_import_snapshot') AND uploaded_at < $1",
              [scope.catalogBeforeDate],
            )
          : await client.query("SELECT id FROM files WHERE kind IN ('miva_snapshot', 'post_import_snapshot')");
        for (const r of catalogRows) candidateFileIds.add(r.id);
      }

      // Only drop files nothing still points at -- the same file can be
      // reused across runs via the checksum-dedupe upload flow, and a
      // catalog file selected above may still be referenced by a run that
      // wasn't in this clear's scope (or survived a beforeDate filter).
      const fileIdList = Array.from(candidateFileIds);
      const deletableFileIds: string[] = [];
      for (const fid of fileIdList) {
        const { rows: stillRef } = await client.query(
          `SELECT 1 FROM runs WHERE vendor_file_id = $1 OR miva_file_id = $1
           UNION ALL SELECT 1 FROM batches WHERE update_file_id = $1 OR rollback_file_id = $1 OR exception_file_id = $1 OR reconciliation_file_id = $1
           UNION ALL SELECT 1 FROM legacy_comparisons WHERE legacy_file_id = $1
           UNION ALL SELECT 1 FROM post_import_verifications WHERE post_import_file_id = $1
           LIMIT 1`,
          [fid],
        );
        if (stillRef.length === 0) deletableFileIds.push(fid);
      }

      let totalFileBytes = 0;
      let deletedFileStoragePaths: string[] = [];
      if (deletableFileIds.length > 0) {
        const { rows: fileRows } = await client.query("SELECT storage_path, size_bytes FROM files WHERE id = ANY($1)", [
          deletableFileIds,
        ]);
        totalFileBytes = fileRows.reduce((sum, f) => sum + Number(f.size_bytes ?? 0), 0);
        deletedFileStoragePaths = fileRows.map((f) => f.storage_path);
        await client.query("DELETE FROM files WHERE id = ANY($1)", [deletableFileIds]);
      }

      let activityLogEntries = 0;
      if (scope.activityLog) {
        const {
          rows: [{ c }],
        } = await client.query("SELECT COUNT(*)::int AS c FROM audit_log");
        activityLogEntries = c;
        await client.query("DELETE FROM audit_log");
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

      await client.query(dryRun ? "ROLLBACK" : "COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async listAuditLog(limit = 200): Promise<AuditLogRecord[]> {
    const { rows } = await this.getPool().query(
      `SELECT audit_log.*, users.email AS actor_email
       FROM audit_log
       LEFT JOIN users ON users.id = audit_log.actor_id
       ORDER BY audit_log.created_at DESC
       LIMIT $1`,
      [limit],
    );
    return rows.map(mapAuditLogRow);
  }

  // ---------- Vendor configs ----------

  async listVendorConfigs(): Promise<VendorConfigRecord[]> {
    const { rows } = await this.getPool().query("SELECT * FROM vendor_configs ORDER BY vendor_label");
    return rows.map(mapVendorConfigRow);
  }

  async findVendorConfigByKey(key: string): Promise<VendorConfigRecord | null> {
    const { rows } = await this.getPool().query("SELECT * FROM vendor_configs WHERE vendor_key = $1", [key]);
    if (rows.length === 0) return null;
    return mapVendorConfigRow(rows[0]);
  }

  async insertVendorConfig(input: InsertVendorConfigInput): Promise<VendorConfigRecord> {
    const { rows } = await this.getPool().query(
      `INSERT INTO vendor_configs
        (vendor_key, vendor_label, in_stock_threshold, timezone, brand_allowlist, match_strategy, missing_blocker_code, file_shape, column_mapping, plugin_filename)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        input.vendorKey,
        input.vendorLabel,
        input.inStockThreshold,
        input.timezone,
        input.brandAllowlist,
        input.matchStrategy,
        input.missingBlockerCode ?? null,
        input.fileShape,
        input.columnMapping ? JSON.stringify(input.columnMapping) : null,
        input.pluginFilename ?? null,
      ],
    );
    return mapVendorConfigRow(rows[0]);
  }

  async updateVendorConfig(key: string, patch: UpdateVendorConfigPatch): Promise<VendorConfigRecord> {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.vendorLabel !== undefined) {
      params.push(patch.vendorLabel);
      sets.push(`vendor_label = $${params.length}`);
    }
    if (patch.inStockThreshold !== undefined) {
      params.push(patch.inStockThreshold);
      sets.push(`in_stock_threshold = $${params.length}`);
    }
    if (patch.timezone !== undefined) {
      params.push(patch.timezone);
      sets.push(`timezone = $${params.length}`);
    }
    if (patch.brandAllowlist !== undefined) {
      params.push(patch.brandAllowlist);
      sets.push(`brand_allowlist = $${params.length}`);
    }
    if (patch.matchStrategy !== undefined) {
      params.push(patch.matchStrategy);
      sets.push(`match_strategy = $${params.length}`);
    }
    if (patch.columnMapping !== undefined) {
      params.push(patch.columnMapping ? JSON.stringify(patch.columnMapping) : null);
      sets.push(`column_mapping = $${params.length}`);
    }
    if (patch.discontinuedThreshold !== undefined) {
      params.push(patch.discontinuedThreshold);
      sets.push(`discontinued_threshold = $${params.length}`);
    }
    if (patch.updateAllOnSharedKey !== undefined) {
      params.push(patch.updateAllOnSharedKey);
      sets.push(`update_all_on_shared_key = $${params.length}`);
    }
    if (patch.activeParserVersion !== undefined) {
      params.push(patch.activeParserVersion);
      sets.push(`active_parser_version = $${params.length}`);
    }
    if (patch.isActive !== undefined) {
      params.push(patch.isActive);
      sets.push(`is_active = $${params.length}`);
    }
    sets.push("updated_at = now()");
    params.push(key);
    const { rows } = await this.getPool().query(
      `UPDATE vendor_configs SET ${sets.join(", ")} WHERE vendor_key = $${params.length} RETURNING *`,
      params,
    );
    if (rows.length === 0) throw new Error(`Vendor config ${key} not found.`);
    return mapVendorConfigRow(rows[0]);
  }

  async deactivateVendorConfig(key: string): Promise<void> {
    await this.getPool().query("UPDATE vendor_configs SET is_active = false, updated_at = now() WHERE vendor_key = $1", [key]);
  }

  // ---------- Vendor discontinued items ----------

  async upsertDiscontinuedItems(
    vendorKey: string,
    items: DiscontinuedItemInput[],
    sourceFileId: string | null,
    source: DiscontinuedItemSource = "list",
  ): Promise<UpsertDiscontinuedItemsResult> {
    const client = await this.getPool().connect();
    let added = 0;
    let updated = 0;
    let relisted = 0;
    try {
      await client.query("BEGIN");
      for (const item of items) {
        const prior = await client.query(
          `SELECT revived_at, to_char(revived_discontinued_date, 'YYYY-MM-DD') AS revived_discontinued_date
             FROM vendor_discontinued_items WHERE vendor_key = $1 AND normalized_upc = $2`,
          [vendorKey, item.normalizedUpc],
        );
        const priorRow = prior.rows[0] as { revived_at: Date | null; revived_discontinued_date: string | null } | undefined;
        if (
          relistsRevivedItem(
            priorRow ? { revivedAt: priorRow.revived_at ? new Date(priorRow.revived_at).toISOString() : null, revivedDiscontinuedDate: priorRow.revived_discontinued_date } : undefined,
            item.discontinuedDate,
          )
        ) {
          await client.query(
            "UPDATE vendor_discontinued_items SET revived_at = NULL, revived_by = NULL, revived_discontinued_date = NULL WHERE vendor_key = $1 AND normalized_upc = $2",
            [vendorKey, item.normalizedUpc],
          );
          relisted++;
        }
        // xmax = 0 is true only for a freshly inserted row, which tells an insert from an ON CONFLICT update.
        const { rows } = await client.query(
          `INSERT INTO vendor_discontinued_items
            (vendor_key, normalized_upc, item_no, description, division, category, discontinued_date, source_file_id, source)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (vendor_key, normalized_upc) DO UPDATE SET
             item_no = EXCLUDED.item_no, description = EXCLUDED.description, division = EXCLUDED.division,
             category = EXCLUDED.category, discontinued_date = EXCLUDED.discontinued_date,
             source_file_id = EXCLUDED.source_file_id, updated_at = now()
           RETURNING (xmax = 0) AS inserted`,
          [vendorKey, item.normalizedUpc, item.itemNo, item.description, item.division, item.category, item.discontinuedDate, sourceFileId, source],
        );
        if (rows[0]?.inserted) added++;
        else updated++;
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    return { added, updated, relisted };
  }

  private static readonly DISCONTINUED_COLUMNS = `vendor_key, normalized_upc, item_no, description, division, category,
              to_char(discontinued_date, 'YYYY-MM-DD') AS discontinued_date, source_file_id, created_at, updated_at,
              revived_at, revived_by, to_char(revived_discontinued_date, 'YYYY-MM-DD') AS revived_discontinued_date, source`;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private mapDiscontinuedItem(row: any): DiscontinuedItemRecord {
    return {
      vendorKey: row.vendor_key,
      normalizedUpc: row.normalized_upc,
      itemNo: row.item_no ?? null,
      description: row.description ?? null,
      division: row.division ?? null,
      category: row.category ?? null,
      discontinuedDate: row.discontinued_date ?? null,
      sourceFileId: row.source_file_id ?? null,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      revivedAt: row.revived_at ? new Date(row.revived_at).toISOString() : null,
      revivedBy: row.revived_by ?? null,
      revivedDiscontinuedDate: row.revived_discontinued_date ?? null,
      source: row.source === "vendor_file" ? "vendor_file" : "list",
    };
  }

  async listDiscontinuedItems(vendorKey: string): Promise<DiscontinuedItemRecord[]> {
    const { rows } = await this.getPool().query(
      `SELECT ${PostgresRepository.DISCONTINUED_COLUMNS}
         FROM vendor_discontinued_items WHERE vendor_key = $1
         ORDER BY vendor_discontinued_items.discontinued_date DESC NULLS LAST, normalized_upc`,
      [vendorKey],
    );
    return rows.map((row) => this.mapDiscontinuedItem(row));
  }

  async listDiscontinuedUpcs(vendorKey: string): Promise<string[]> {
    const { rows } = await this.getPool().query(
      "SELECT normalized_upc FROM vendor_discontinued_items WHERE vendor_key = $1 AND revived_at IS NULL",
      [vendorKey],
    );
    return rows.map((r) => r.normalized_upc as string);
  }

  async listBroughtBackKeys(vendorKey: string): Promise<string[]> {
    const { rows } = await this.getPool().query(
      "SELECT normalized_upc FROM vendor_discontinued_items WHERE vendor_key = $1 AND revived_at IS NOT NULL",
      [vendorKey],
    );
    return rows.map((r) => r.normalized_upc as string);
  }

  async setDiscontinuedItemRevived(vendorKey: string, normalizedUpc: string, revivedBy: string | null): Promise<DiscontinuedItemRecord | null> {
    const pool = this.getPool();
    if (revivedBy === null) {
      await pool.query(
        "UPDATE vendor_discontinued_items SET revived_at = NULL, revived_by = NULL, revived_discontinued_date = NULL WHERE vendor_key = $1 AND normalized_upc = $2",
        [vendorKey, normalizedUpc],
      );
    } else {
      await pool.query(
        "UPDATE vendor_discontinued_items SET revived_at = now(), revived_by = $3, revived_discontinued_date = discontinued_date WHERE vendor_key = $1 AND normalized_upc = $2",
        [vendorKey, normalizedUpc, revivedBy],
      );
    }
    const { rows } = await pool.query(
      `SELECT ${PostgresRepository.DISCONTINUED_COLUMNS} FROM vendor_discontinued_items WHERE vendor_key = $1 AND normalized_upc = $2`,
      [vendorKey, normalizedUpc],
    );
    return rows[0] ? this.mapDiscontinuedItem(rows[0]) : null;
  }

  // ---------- Email autopilot ----------

  async hasAutopilotMessage(messageId: string): Promise<boolean> {
    const { rows } = await this.getPool().query("SELECT 1 FROM autopilot_messages WHERE message_id = $1", [messageId]);
    return rows.length > 0;
  }

  async getAutopilotMessageOutcome(messageId: string): Promise<AutopilotMessageRecord["outcome"] | null> {
    const { rows } = await this.getPool().query("SELECT outcome FROM autopilot_messages WHERE message_id = $1", [messageId]);
    return (rows[0]?.outcome as AutopilotMessageRecord["outcome"] | undefined) ?? null;
  }

  async insertAutopilotMessage(input: InsertAutopilotMessageInput): Promise<AutopilotMessageRecord | null> {
    const { rows } = await this.getPool().query(
      "INSERT INTO autopilot_messages (message_id, sender, subject, outcome, vendor_key, file_id, run_id, details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (message_id) DO NOTHING RETURNING *",
      [
        input.messageId,
        input.sender,
        input.subject,
        input.outcome,
        input.vendorKey ?? null,
        input.fileId ?? null,
        input.runId ?? null,
        JSON.stringify(input.details ?? {}),
      ],
    );
    return rows[0] ? mapAutopilotMessageRow(rows[0]) : null;
  }

  async listAutopilotMessages(limit = 50): Promise<AutopilotMessageRecord[]> {
    const { rows } = await this.getPool().query("SELECT * FROM autopilot_messages ORDER BY created_at DESC LIMIT $1", [limit]);
    return rows.map(mapAutopilotMessageRow);
  }

  async findLatestAutopilotMessageForFile(fileId: string): Promise<AutopilotMessageRecord | null> {
    const { rows } = await this.getPool().query(
      "SELECT * FROM autopilot_messages WHERE file_id = $1 AND outcome IN ('REVIEWED','HELD') ORDER BY created_at DESC LIMIT 1",
      [fileId],
    );
    return rows[0] ? mapAutopilotMessageRow(rows[0]) : null;
  }

  // ---------- Catalog views ----------

  async listCatalogViewsVisibleTo(userId: string): Promise<CatalogViewRecord[]> {
    const { rows } = await this.getPool().query(
      "SELECT * FROM catalog_views WHERE owner_user_id = $1 OR is_shared = true ORDER BY updated_at DESC",
      [userId],
    );
    return rows.flatMap((r) => mapCatalogViewRow(r) ?? []);
  }

  async findCatalogViewById(id: string): Promise<CatalogViewRecord | null> {
    const { rows } = await this.getPool().query("SELECT * FROM catalog_views WHERE id = $1", [id]);
    return rows[0] ? mapCatalogViewRow(rows[0]) : null;
  }

  async insertCatalogView(input: InsertCatalogViewInput): Promise<CatalogViewRecord> {
    const { rows } = await this.getPool().query(
      "INSERT INTO catalog_views (name, owner_user_id, is_shared, config) VALUES ($1,$2,$3,$4) RETURNING *",
      [input.name, input.ownerUserId, input.isShared, JSON.stringify(input.config)],
    );
    return mapCatalogViewRow(rows[0])!;
  }

  async updateCatalogView(id: string, patch: UpdateCatalogViewPatch): Promise<CatalogViewRecord> {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.name !== undefined) {
      params.push(patch.name);
      sets.push(`name = $${params.length}`);
    }
    if (patch.isShared !== undefined) {
      params.push(patch.isShared);
      sets.push(`is_shared = $${params.length}`);
    }
    if (patch.config !== undefined) {
      params.push(JSON.stringify(patch.config));
      sets.push(`config = $${params.length}`);
    }
    sets.push("updated_at = now()");
    params.push(id);
    const { rows } = await this.getPool().query(`UPDATE catalog_views SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`, params);
    if (rows.length === 0) throw new Error(`Catalog view ${id} not found.`);
    return mapCatalogViewRow(rows[0])!;
  }

  async deleteCatalogView(id: string): Promise<void> {
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM catalog_view_defaults WHERE view_id = $1", [id]);
      await client.query("DELETE FROM catalog_views WHERE id = $1", [id]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getCatalogViewDefault(scope: string): Promise<string | null> {
    const { rows } = await this.getPool().query("SELECT view_id FROM catalog_view_defaults WHERE scope = $1", [scope]);
    return rows[0]?.view_id ?? null;
  }

  async setCatalogViewDefault(scope: string, viewId: string | null): Promise<void> {
    if (viewId === null) {
      await this.getPool().query("DELETE FROM catalog_view_defaults WHERE scope = $1", [scope]);
      return;
    }
    await this.getPool().query(
      "INSERT INTO catalog_view_defaults (scope, view_id) VALUES ($1, $2) ON CONFLICT (scope) DO UPDATE SET view_id = EXCLUDED.view_id",
      [scope, viewId],
    );
  }
}

/** Null when the stored config no longer validates, so one bad row is skipped instead of breaking the whole list. */
function mapCatalogViewRow(row: Record<string, unknown>): CatalogViewRecord | null {
  // node-postgres hands JSONB back already parsed; accept a string too in case a driver setting changes that.
  const raw = typeof row.config === "string" ? safeJson(row.config) : row.config;
  const config = parseCatalogViewConfig(raw);
  if (!config) return null;
  return {
    id: String(row.id),
    name: String(row.name),
    ownerUserId: String(row.owner_user_id),
    isShared: Boolean(row.is_shared),
    config,
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * password_hash stays NOT NULL at the schema level (kept mechanically in
 * sync with the SQLite path) -- a Google-only user is stored with this
 * sentinel instead of a real hash. It is never a valid bcrypt hash, so
 * bcrypt.compare against it always returns false.
 */
const PASSWORD_HASH_SENTINEL = "";

function mapAuditLogRow(row: Record<string, unknown>): AuditLogRecord {
  return {
    id: row.id as string,
    actorId: (row.actor_id as string | null) ?? null,
    actorEmail: (row.actor_email as string | null) ?? null,
    action: row.action as string,
    entityType: row.entity_type as string,
    entityId: (row.entity_id as string | null) ?? null,
    details: (row.details as Record<string, unknown>) ?? {},
    createdAt: (row.created_at as Date).toISOString(),
  };
}

function mapUserRow(row: Record<string, unknown>): UserRecord {
  const passwordHash = row.password_hash as string;
  return {
    id: row.id as string,
    email: row.email as string,
    passwordHash: passwordHash === PASSWORD_HASH_SENTINEL ? null : passwordHash,
    role: row.role as UserRecord["role"],
    googleId: (row.google_id as string | null) ?? null,
    displayName: (row.display_name as string | null) ?? null,
    isActive: row.is_active as boolean,
    isFinalApprover: row.is_final_approver === true,
  };
}

function mapStandingApprovalRow(row: Record<string, unknown>): StandingApprovalRecord {
  const iso = (v: unknown) => (v ? (v as Date).toISOString() : null);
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
    createdAt: iso(row.created_at)!,
    revokedBy: (row.revoked_by as string | null) ?? null,
    revokedAt: iso(row.revoked_at),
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
    rowCount: row.row_count === null ? null : Number(row.row_count),
    uploadedAt: (row.uploaded_at as Date).toISOString(),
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
    brandAllowlist: (row.brand_allowlist as string[]) ?? [],
    matchStrategy: row.match_strategy as VendorConfigRecord["matchStrategy"],
    missingBlockerCode: (row.missing_blocker_code as VendorConfigRecord["missingBlockerCode"]) ?? null,
    discontinuedThreshold: row.discontinued_threshold === null || row.discontinued_threshold === undefined ? null : Number(row.discontinued_threshold),
    updateAllOnSharedKey: row.update_all_on_shared_key === true,
    fileShape: row.file_shape as VendorConfigRecord["fileShape"],
    columnMapping: (row.column_mapping as VendorConfigRecord["columnMapping"]) ?? null,
    pluginFilename: (row.plugin_filename as string | null) ?? null,
    activeParserVersion: (row.active_parser_version as string | null) ?? null,
    isActive: row.is_active as boolean,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

function mapRunRow(row: Record<string, unknown>): RunRecord {
  return {
    id: row.id as string,
    vendorFileId: row.vendor_file_id as string,
    mivaFileId: row.miva_file_id as string,
    ruleId: row.rule_id as string,
    ruleConfigHash: row.rule_config_hash as string,
    runDate: (row.run_date as Date).toISOString().slice(0, 10),
    status: row.status as RunStatus,
    failureReason: (row.failure_reason as string | null) ?? null,
    createdAt: (row.created_at as Date).toISOString(),
    closedAt: row.closed_at ? (row.closed_at as Date).toISOString() : null,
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
    createdAt: (row.created_at as Date).toISOString(),
    rolledBackAt: row.rolled_back_at ? (row.rolled_back_at as Date).toISOString() : null,
    createdBy: (row.created_by as string | null) ?? null,
  };
}

function mapReviewRowView(row: Record<string, unknown>): ReviewRowView {
  const current = row.current_values as ManagedValues;
  const proposed = row.proposed_values as ManagedValues;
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
    warningCodes: (row.warning_codes as ReconciliationRow["warningCodes"]) ?? [],
    blockerCodes: (row.blocker_codes as ReconciliationRow["blockerCodes"]) ?? [],
    totalQtyRaw: (row.total_qty_raw as string) ?? null,
    expectedDate: (row.expected_date as string) ?? null,
    expectedDateSources: (row.expected_date_sources as WarehouseCode[]) ?? [],
    current,
    proposed,
    changed: row.changed as boolean,
    isEligibleForApproval: row.is_eligible_for_approval as boolean,
    productPhase: (row.product_phase as string | null) ?? null,
    skuSiblings: (row.sku_siblings as ReconciliationRow["skuSiblings"]) ?? null,
    standingApproval: (row.standing_approval as ReconciliationRow["standingApproval"]) ?? null,
  };
  const decision: DecisionRecord = {
    id: row.decision_id as string,
    reconciliationRowId: row.id as string,
    runId: row.run_id as string,
    status: row.decision_status as DecisionRecord["status"],
    warningsAtDecision: (row.warnings_at_decision as string[]) ?? [],
    decidedAt: row.decided_at ? (row.decided_at as Date).toISOString() : null,
    batchId: (row.batch_id as string) ?? null,
    locked: row.locked as boolean,
    standingApprovalId: (row.standing_approval_id as string | null) ?? null,
  };
  return { row: reconRow, decision };
}

function mapAutopilotMessageRow(row: Record<string, unknown>): AutopilotMessageRecord {
  const raw = row.details;
  const details = typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : ((raw as Record<string, unknown> | null) ?? {});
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
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}
