import { isStandingApprovalEligible } from "@cozywinters/shared";
import { getRepository, type StandingApprovalRecord } from "../db";
import { ForbiddenError, NotFoundError } from "../errors";

/**
 * Standing approvals (Cale, 2026-12-02). See packages/shared/src/standingApprovals.ts for what a
 * row's target and fingerprint cover. Only a user flagged "Final approver" can create one; any
 * admin can revoke one (revoking only makes the app stricter).
 */

export async function assertFinalApprover(userId: string): Promise<void> {
  const user = await getRepository().findUserById(userId);
  if (!user || !user.isActive || !user.isFinalApprover) {
    throw new ForbiddenError("Only a final approver can approve a warning for future runs.");
  }
}

/**
 * Auto-approves every PENDING, unlocked, eligible WARNING row in the run whose target matches an
 * active standing approval exactly (vendor, scope, group key and fingerprint). Decided by the
 * approval's creator, linked to the approval, one audit entry per row. Returns the count.
 */
export async function applyStandingApprovals(runId: string): Promise<number> {
  const repo = getRepository();
  const active = (await repo.listStandingApprovals()).filter((a) => a.revokedAt === null);
  if (active.length === 0) return 0;
  const byKey = new Map<string, StandingApprovalRecord>();
  for (const a of active) byKey.set(`${a.vendorKey}\u0000${a.scope}\u0000${a.groupKey}`, a);

  const rows = await repo.listRunRows(runId, { reviewClass: ["WARNING"], decisionStatus: ["PENDING"] });
  let applied = 0;
  for (const v of rows) {
    const t = v.row.standingApproval;
    if (!t || v.decision.locked || !isStandingApprovalEligible(v.row)) continue;
    const approval = byKey.get(`${t.vendorKey}\u0000${t.scope}\u0000${t.groupKey}`);
    if (!approval || approval.fingerprint !== t.fingerprint) continue;
    await repo.setDecision(v.row.id, "APPROVED_WARNING_ACK", v.row.warningCodes, approval.createdBy, approval.id);
    await repo.insertAuditLog({
      actorId: approval.createdBy,
      action: "STANDING_APPROVAL_APPLIED",
      entityType: "reconciliation_row",
      entityId: v.row.id,
      details: { runId, standingApprovalId: approval.id, productCode: v.row.productCode, warningCodes: v.row.warningCodes },
    });
    applied++;
  }
  return applied;
}

/** Called when a final approver approves a row with "Remember for future runs". Replaces any earlier approval for the same group, then applies to the rest of this run's group. */
export async function createStandingApprovalFromRow(runId: string, rowId: string, userId: string): Promise<StandingApprovalRecord> {
  await assertFinalApprover(userId);
  const repo = getRepository();
  const view = await repo.getRunRow(runId, rowId);
  if (!view) throw new NotFoundError("Reconciliation row not found.");
  const t = view.row.standingApproval;
  if (!t || !isStandingApprovalEligible(view.row)) {
    throw new ForbiddenError("This row's warnings can't be approved for future runs (only Shared SKU/UPC and Replaced SKU warnings, with no other warnings).");
  }
  const approval = await repo.insertStandingApproval({ ...t, sourceRunId: runId, createdBy: userId });
  await repo.insertAuditLog({
    actorId: userId,
    action: "STANDING_APPROVAL_CREATED",
    entityType: "standing_approval",
    entityId: approval.id,
    details: { runId, rowId, vendorKey: t.vendorKey, scope: t.scope, groupKey: t.groupKey, summary: t.summary },
  });
  await applyStandingApprovals(runId);
  return approval;
}

export async function revokeStandingApproval(id: string, userId: string): Promise<StandingApprovalRecord> {
  const repo = getRepository();
  const approval = await repo.revokeStandingApproval(id, userId);
  if (!approval) throw new NotFoundError("Standing approval not found.");
  await repo.insertAuditLog({
    actorId: userId,
    action: "STANDING_APPROVAL_REVOKED",
    entityType: "standing_approval",
    entityId: id,
    details: { vendorKey: approval.vendorKey, scope: approval.scope, summary: approval.summary },
  });
  return approval;
}
