import type { MivaRawRow, ReconciliationRow, StandingApprovalScope, StandingApprovalTarget, WarningCode } from "./types";

/**
 * Standing approvals (Cale, 2026-12-02): a final approver can approve a SHARED_MIVA_KEY or
 * VENDOR_SKU_REPLACED warning "for future runs". Later runs auto-approve the same warning for as
 * long as the situation is identical; anything that changes the fingerprint (a product's GTIN or
 * MPN, a product joining or leaving the group, the SKUs the vendor lists on the UPC) or any other
 * warning appearing on the row sends it back to normal review.
 *
 * It approves the warning, not the values: quantities and statuses are recalculated every run.
 */

const SCOPE_CODES: Record<StandingApprovalScope, WarningCode[]> = {
  SHARED_MIVA_KEY: ["SHARED_MIVA_KEY"],
  VENDOR_SKU_REPLACED: ["VENDOR_SKU_REPLACED", "VENDOR_SKU_REPLACED_MPN_UNMATCHED"],
};

function scopeFor(row: ReconciliationRow): StandingApprovalScope | null {
  if (row.matchOutcome !== "MATCHED" || row.warningCodes.length === 0) return null;
  for (const scope of Object.keys(SCOPE_CODES) as StandingApprovalScope[]) {
    const allowed = SCOPE_CODES[scope];
    // Every warning on the row must belong to this one family: a second, unrelated warning
    // (e.g. MIVA_MARKED_DISCONTINUED) always needs a person.
    if (row.warningCodes.every((c) => allowed.includes(c))) return scope;
  }
  return null;
}

/** True when this row, as it stands, may be approved for future runs or auto-approved by a standing approval. */
export function isStandingApprovalEligible(row: ReconciliationRow): boolean {
  return row.reviewClass === "WARNING" && row.isEligibleForApproval && !!row.standingApproval && scopeFor(row) === row.standingApproval.scope;
}

const clean = (v: string | null | undefined) => (v ?? "").trim();

/**
 * Fills row.standingApproval on every MATCHED row whose warnings are all from one standing-approval
 * family (including UNCHANGED rows, so a group's fingerprint lists every member). Pure: returns new
 * row objects and leaves the input untouched.
 */
export function attachStandingApprovalTargets(rows: ReconciliationRow[], mivaRows: MivaRawRow[], vendorKey: string): ReconciliationRow[] {
  const miva = new Map<string, MivaRawRow>();
  for (const m of mivaRows) if (!miva.has(m.productCode)) miva.set(m.productCode, m);
  const productId = (code: string) => {
    const m = miva.get(code);
    return `${code}|GTIN=${clean(m?.gtinRaw)}|MPN=${clean(m?.mpnRaw)}`;
  };

  // SHARED_MIVA_KEY: the group is every product the one vendor identifier matched this run.
  const sharedGroups = new Map<string, Set<string>>();
  for (const r of rows) {
    if (r.matchOutcome !== "MATCHED" || !r.warningCodes.includes("SHARED_MIVA_KEY") || !r.normalizedUpc || !r.productCode) continue;
    const set = sharedGroups.get(r.normalizedUpc) ?? new Set<string>();
    set.add(r.productCode);
    sharedGroups.set(r.normalizedUpc, set);
  }

  return rows.map((r) => {
    const scope = scopeFor(r);
    if (!scope || !r.productCode) return { ...r, standingApproval: null };

    let target: StandingApprovalTarget | null = null;
    if (scope === "SHARED_MIVA_KEY" && r.normalizedUpc) {
      const members = [...(sharedGroups.get(r.normalizedUpc) ?? [])].sort();
      target = {
        vendorKey,
        scope,
        groupKey: r.normalizedUpc,
        fingerprint: members.map(productId).join(";"),
        summary: `${r.rawUpc ?? r.normalizedUpc} shared by ${members.join(", ")}`,
      };
    } else if (scope === "VENDOR_SKU_REPLACED" && r.skuSiblings) {
      const skus = [clean(r.skuSiblings.rowSku), ...r.skuSiblings.siblings.map((s) => clean(s.sku))].sort();
      const groupKey = clean(r.skuSiblings.upc) || clean(r.normalizedUpc);
      if (groupKey) {
        target = {
          vendorKey,
          scope,
          // Per product: one UPC group can (rarely) anchor two Miva products.
          groupKey: `${groupKey}|${r.productCode}`,
          fingerprint: `${productId(r.productCode)};MATCHED_SKU=${clean(r.skuSiblings.rowSku)};SKUS=${skus.join(",")}`,
          summary: `${r.productCode}: UPC ${groupKey} listed under ${skus.join(", ")}; matched ${clean(r.skuSiblings.rowSku)}`,
        };
      }
    }
    return { ...r, standingApproval: target };
  });
}
