-- Standing approvals (Cale, 2026-12-02). A user flagged as final approver can approve a
-- SHARED_MIVA_KEY or VENDOR_SKU_REPLACED warning "for future runs". Later runs auto-approve the
-- same warning while the fingerprint (products in the group, their GTIN/MPN, the SKUs on the UPC)
-- is identical. See packages/shared/src/standingApprovals.ts.
ALTER TABLE users ADD COLUMN is_final_approver INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS standing_approvals (
  id TEXT PRIMARY KEY,
  vendor_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  group_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  summary TEXT NOT NULL,
  source_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  revoked_by TEXT REFERENCES users(id),
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_standing_approvals_lookup ON standing_approvals (vendor_key, scope, group_key);

-- What a standing approval of this row would cover (JSON StandingApprovalTarget), and which
-- standing approval auto-approved a decision (NULL when a person decided it).
ALTER TABLE reconciliation_rows ADD COLUMN standing_approval TEXT;
ALTER TABLE decisions ADD COLUMN standing_approval_id TEXT REFERENCES standing_approvals(id) ON DELETE SET NULL;
