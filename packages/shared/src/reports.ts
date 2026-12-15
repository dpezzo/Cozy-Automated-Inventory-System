import type { BlockerCode, ReconciliationRow, WarningCode } from "./types";
import { vendorConfigByRuleId } from "./vendorRegistry";
import { diffFields } from "./managedValues";

const MATCH_METHOD_BY_STRATEGY = {
  "upc-to-gtin": "EXACT_UPC_TO_GTIN",
  "sku-to-mpn": "EXACT_SKU_TO_MPN",
  "upc-or-sku": "EXACT_UPC_OR_SKU",
} as const;

/** Deterministic display order: natural vendor source-row order, Miva-only rows last. */
export function sortForReview<T extends ReconciliationRow>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const aKey = a.sourceRowNumber ?? Number.MAX_SAFE_INTEGER;
    const bKey = b.sourceRowNumber ?? Number.MAX_SAFE_INTEGER;
    if (aKey !== bKey) return aKey - bKey;
    return (a.productCode ?? "").localeCompare(b.productCode ?? "");
  });
}

/** Deterministic batch order per MVP_CSV_Contracts.md section 1: by product code, stable tie-breaker. */
export function sortForBatch(rows: ReconciliationRow[]): ReconciliationRow[] {
  return [...rows].sort((a, b) => {
    const codeCompare = (a.productCode ?? "").localeCompare(b.productCode ?? "");
    if (codeCompare !== 0) return codeCompare;
    return (a.sourceRowNumber ?? 0) - (b.sourceRowNumber ?? 0);
  });
}

export interface ExceptionRowView {
  sourceRowNumber: number | null;
  itemNo: string | null;
  productCode: string | null;
  severity: "WARNING" | "BLOCKED";
  reasonCodes: string;
  approvalEligibility: "NEVER" | "INDIVIDUAL_WITH_ACK";
}

export function toExceptionRows(rows: ReconciliationRow[]): ExceptionRowView[] {
  return sortForReview(rows)
    .filter((r) => r.reviewClass === "WARNING" || r.reviewClass === "BLOCKED")
    .map((r) => {
      const severity: "WARNING" | "BLOCKED" = r.reviewClass === "WARNING" ? "WARNING" : "BLOCKED";
      const codes = severity === "WARNING" ? r.warningCodes : r.blockerCodes;
      return {
        sourceRowNumber: r.sourceRowNumber,
        itemNo: r.itemNo,
        productCode: r.productCode,
        severity,
        reasonCodes: codes.join(","),
        approvalEligibility: severity === "WARNING" ? "INDIVIDUAL_WITH_ACK" : "NEVER",
      };
    });
}

/**
 * Vendor exception report categories -- a curated subset of BlockerCode/
 * WarningCode grouped into plain-language buckets a vendor can act on.
 * Deliberately excludes UNKNOWN_MIVA_BRAND and DUPLICATE_MIVA_GTIN/MPN: those
 * are Miva-side catalog/config issues, not something the vendor's own file
 * caused or can fix.
 */
export const VENDOR_EXCEPTION_CATEGORIES = {
  DUPLICATE_IDENTIFIER: ["DUPLICATE_VENDOR_UPC", "DUPLICATE_VENDOR_SKU", "IDENTIFIER_MISMATCH"],
  MISSING_OR_INVALID_IDENTIFIER: ["BLANK_UPC", "NONNUMERIC_UPC", "BLANK_VENDOR_SKU"],
  MISSING_OR_INVALID_QUANTITY: ["BLANK_TOTAL_QTY", "NEGATIVE_TOTAL_QTY", "INVALID_TOTAL_QTY"],
  MISSING_FROM_VENDOR_FILE: ["MISSING_FROM_VENDOR", "MISSING_FROM_OLLIIX", "MISSING_FROM_VENDOR_PROPOSED_NLA", "MISSING_FROM_VENDOR_UNCONFIRMED_NLA"],
  DATA_WARNINGS: [
    "WAREHOUSE_TOTAL_MISMATCH",
    "EXPECTED_DATE_CONFLICT",
    "DATE_WITH_NONPOSITIVE_INCOMING_QTY",
    "INCOMING_QTY_WITHOUT_DATE",
    "AMBIGUOUS_INCOMING_DATE",
  ],
  // Warnings about the matched Miva product's own current state (already NLA, not tracked,
  // parent inactive) and the vendor's lifecycle phase. Not something the vendor can fix, but
  // they are exactly the rows a reviewer needs to see in the exported report.
  MIVA_STATUS_WARNINGS: ["MIVA_NOT_DROPSHIP_TRACKED", "MIVA_CURRENTLY_NLA", "MIVA_MARKED_DISCONTINUED", "MIVA_PARENT_INACTIVE", "MIVA_TRACKED_STOCK_EMPTY"],
  PRODUCT_PHASE_WARNINGS: ["UNRECOGNIZED_PRODUCT_PHASE"],
  UNMATCHED_IN_MIVA: ["NO_MIVA_MATCH"],
} as const satisfies Record<string, (BlockerCode | WarningCode)[]>;

export type VendorExceptionCategory = keyof typeof VENDOR_EXCEPTION_CATEGORIES;

export interface VendorExceptionRowView {
  itemNo: string | null;
  vendorUpc: string | null;
  productCode: string | null;
  description: string | null;
  /** Miva's current inventory status (e.g. "IN STOCK", "SOLD OUT", "NO LONGER AVAILABLE") -- blank when the row was blocked before a Miva product was ever identified (e.g. blank/malformed identifier), since there's nothing to report a status for. */
  mivaStatus: string | null;
  totalQtyRaw: string | null;
  reasonCodes: string;
  detail: string;
  /** Same wording as Run Review's Outcome column ("Matched", "Miva only", ...). */
  outcome: string;
  reviewClass: string;
  proposedStatus: string | null;
  proposedRestock: string | null;
  productPhase: string | null;
  /** Same wording as Run Review's Changed fields column. */
  changedFields: string;
  /** Run Review's Decision column (PENDING / APPROVED / ...); blank when the caller did not supply decisions. */
  decision: string;
}

/** Run Review's friendly Outcome wording; any other outcome is shown as its raw value, same as the screen. */
const OUTCOME_LABELS: Record<string, string> = {
  MATCHED: "Matched",
  "MISSING - REVIEW REQUIRED": "Miva only",
  "IN MIVA - NOT TRACKED": "Not tracked",
};

const MANAGED_FIELD_LABELS: Record<string, string> = {
  simpleInventory: "Status",
  availability: "Availability",
  restockMessage: "Restock",
  dataFeed: "Datafeed",
  shoppingFeed: "Shopping feed",
  dsInvMgt: "Dropship Inventory Management",
};

/**
 * Vendor-facing exception rows: a curated, richer alternative to
 * toExceptionRows (which is internal-only and includes Miva-side reasons).
 * `categories` selects which VENDOR_EXCEPTION_CATEGORIES buckets to include;
 * an empty array yields no rows.
 */
export function toVendorExceptionRows(
  rows: (ReconciliationRow & { decisionStatus?: string })[],
  categories: VendorExceptionCategory[],
  options: { all?: boolean } = {},
): VendorExceptionRowView[] {
  const allowedCodes = new Set<string>(categories.flatMap((c) => VENDOR_EXCEPTION_CATEGORIES[c]));
  if (allowedCodes.size === 0 && !options.all) return [];

  const sorted = sortForReview(rows);
  // A row's reasons are its warnings AND blockers together (never one or the other by class):
  // previously a WARNING row was only matched on its warning codes against a category list that
  // held almost no warning codes, so ticking any box exported no warnings at all.
  const codesOf = (r: ReconciliationRow): string[] => [...r.warningCodes, ...r.blockerCodes];
  // options.all: every row regardless of match outcome, class or reason codes (full comparison export).
  const matching = options.all ? sorted : sorted.filter((r) => codesOf(r).some((c) => allowedCodes.has(c)));

  // Groups rows sharing a raw vendor identifier so a DUPLICATE_VENDOR_UPC/SKU
  // row's detail can name its sibling(s) directly -- the same real-world
  // collision reconcile.ts already detects (via the normalized key), just
  // surfaced here for the vendor to see both sides of, not only their own row.
  const byRawIdentifier = new Map<string, ReconciliationRow[]>();
  for (const r of matching) {
    const key = (r.rawUpc ?? "").trim();
    if (key === "") continue;
    const bucket = byRawIdentifier.get(key);
    if (bucket) bucket.push(r);
    else byRawIdentifier.set(key, [r]);
  }

  return matching.map((r) => {
    const codes = codesOf(r);
    const isDuplicateIdentifier = codes.some(
      (c) => (VENDOR_EXCEPTION_CATEGORIES.DUPLICATE_IDENTIFIER as readonly string[]).includes(c),
    );
    let detail = "";
    if (isDuplicateIdentifier) {
      const siblings = (byRawIdentifier.get((r.rawUpc ?? "").trim()) ?? []).filter((s) => s !== r);
      if (siblings.length > 0) {
        detail = `Also listed as ${siblings.map((s) => `${s.itemNo ?? "(no item no)"} (qty ${s.totalQtyRaw ?? "0"})`).join(", ")}`;
      }
    }
    return {
      itemNo: r.itemNo,
      vendorUpc: r.rawUpc,
      productCode: r.productCode,
      description: r.description,
      mivaStatus: r.current.simpleInventory ?? null,
      totalQtyRaw: r.totalQtyRaw,
      reasonCodes: codes.join(","),
      detail,
      outcome: OUTCOME_LABELS[r.matchOutcome] ?? r.matchOutcome,
      reviewClass: r.reviewClass,
      proposedStatus: r.proposed.simpleInventory ?? null,
      proposedRestock: r.proposed.restockMessage ?? null,
      productPhase: r.productPhase ?? null,
      changedFields: diffFields(r.current, r.proposed)
        .map((f) => MANAGED_FIELD_LABELS[f])
        .join(", "),
      decision: r.decisionStatus ?? "",
    };
  });
}

/** Mirrors Run Review's column order (Product code, Item No, UPC / SKU, Outcome, Class, Warnings/Blockers, Qty, Current status, Proposed status, Proposed restock, Product phase, Changed fields, Decision), plus Description and Detail. */
export const VENDOR_EXCEPTION_HEADERS = [
  "MIVA_PRODUCT_CODE",
  "ITEM_NO",
  "VENDOR_UPC",
  "OUTCOME",
  "CLASS",
  "WARNINGS_BLOCKERS",
  "TOTAL_QTY",
  "CURRENT_STATUS",
  "PROPOSED_STATUS",
  "PROPOSED_RESTOCK",
  "PRODUCT_PHASE",
  "CHANGED_FIELDS",
  "DECISION",
  "DESCRIPTION",
  "DETAIL",
] as const;

export const UPDATE_ROLLBACK_HEADERS = [
  "PRODUCT_CODE",
  "*CUSTOM_SIMPLE_INVENTORY",
  "*DF-AVAILABILITY",
  "*ORD-INV_RESTOCK_DATE_DF-MERG-IN:",
  "*DF-DATAFEED",
  "*DF-SHOPPING_FEED",
  "DROPSHIP_INVENTORY_MANAGEMENT",
] as const;

export interface BatchCsvRow {
  PRODUCT_CODE: string;
  "*CUSTOM_SIMPLE_INVENTORY": string;
  "*DF-AVAILABILITY": string;
  "*ORD-INV_RESTOCK_DATE_DF-MERG-IN:": string;
  "*DF-DATAFEED": string;
  "*DF-SHOPPING_FEED": string;
  DROPSHIP_INVENTORY_MANAGEMENT: string;
}

/** Rows for the immutable Miva update CSV: complete calculated (proposed) managed state. */
export function toUpdateBatchRows(approvedChangedRows: ReconciliationRow[]): BatchCsvRow[] {
  return sortForBatch(approvedChangedRows).map((r) => ({
    PRODUCT_CODE: r.productCode ?? "",
    "*CUSTOM_SIMPLE_INVENTORY": r.proposed.simpleInventory ?? "",
    "*DF-AVAILABILITY": r.proposed.availability ?? "",
    "*ORD-INV_RESTOCK_DATE_DF-MERG-IN:": r.proposed.restockMessage ?? "",
    "*DF-DATAFEED": r.proposed.dataFeed ?? "",
    "*DF-SHOPPING_FEED": r.proposed.shoppingFeed ?? "",
    DROPSHIP_INVENTORY_MANAGEMENT: r.proposed.dsInvMgt ?? "",
  }));
}

/** Rows for the paired rollback CSV: complete pre-run (current) managed state. */
export function toRollbackBatchRows(approvedChangedRows: ReconciliationRow[]): BatchCsvRow[] {
  return sortForBatch(approvedChangedRows).map((r) => ({
    PRODUCT_CODE: r.productCode ?? "",
    "*CUSTOM_SIMPLE_INVENTORY": r.current.simpleInventory ?? "",
    "*DF-AVAILABILITY": r.current.availability ?? "",
    "*ORD-INV_RESTOCK_DATE_DF-MERG-IN:": r.current.restockMessage ?? "",
    "*DF-DATAFEED": r.current.dataFeed ?? "",
    "*DF-SHOPPING_FEED": r.current.shoppingFeed ?? "",
    DROPSHIP_INVENTORY_MANAGEMENT: r.current.dsInvMgt ?? "",
  }));
}

export interface DecisionView {
  reconciliationRowId: string;
  status: "PENDING" | "APPROVED" | "APPROVED_WARNING_ACK" | "REJECTED";
  decidedAt: string | null;
  batchId: string | null;
}

/** Full reconciliation CSV row shape per MVP_CSV_Contracts.md section 6. */
export function toFullReconciliationRows(
  runId: string,
  ruleId: string,
  ruleConfigHash: string,
  entries: { row: ReconciliationRow & { id: string }; decision: DecisionView }[],
) {
  const matchStrategy = vendorConfigByRuleId(ruleId)?.matchStrategy;
  const matchMethod = matchStrategy ? MATCH_METHOD_BY_STRATEGY[matchStrategy] : "EXACT_UPC_TO_GTIN";
  return sortForReview(entries.map((e) => e.row)).map((row) => {
    const entry = entries.find((e) => e.row.id === (row as ReconciliationRow & { id: string }).id)!;
    const r = row as ReconciliationRow & { id: string };
    return {
      RUN_ID: runId,
      RULE_ID: ruleId,
      RULE_CONFIG_HASH: ruleConfigHash,
      SOURCE_ROW_NUMBER: r.sourceRowNumber ?? "",
      ITEM_NO: r.itemNo ?? "",
      RAW_UPC: r.rawUpc ?? "",
      NORMALIZED_UPC: r.normalizedUpc ?? "",
      PRODUCT_CODE: r.productCode ?? "",
      MATCH_OUTCOME: r.matchOutcome,
      MATCH_METHOD: matchMethod,
      CURRENT_SIMPLE_INVENTORY: r.current.simpleInventory ?? "",
      PROPOSED_SIMPLE_INVENTORY: r.proposed.simpleInventory ?? "",
      CURRENT_AVAILABILITY: r.current.availability ?? "",
      PROPOSED_AVAILABILITY: r.proposed.availability ?? "",
      CURRENT_RESTOCK_MESSAGE: r.current.restockMessage ?? "",
      PROPOSED_RESTOCK_MESSAGE: r.proposed.restockMessage ?? "",
      CURRENT_DATAFEED: r.current.dataFeed ?? "",
      PROPOSED_DATAFEED: r.proposed.dataFeed ?? "",
      CURRENT_SHOPPING_FEED: r.current.shoppingFeed ?? "",
      PROPOSED_SHOPPING_FEED: r.proposed.shoppingFeed ?? "",
      CURRENT_DS_INV_MGT: r.current.dsInvMgt ?? "",
      PROPOSED_DS_INV_MGT: r.proposed.dsInvMgt ?? "",
      FIELDS_CHANGED: r.changed ? "1" : "0",
      TOTAL_QTY: r.totalQtyRaw ?? "",
      EXPECTED_DATE: r.expectedDate ?? "",
      EXPECTED_DATE_SOURCES: r.expectedDateSources.join("|"),
      REVIEW_CLASS: r.reviewClass,
      WARNING_CODES: r.warningCodes.join(","),
      BLOCKER_CODES: r.blockerCodes.join(","),
      DECISION_STATUS: entry.decision.status,
      DECISION_TIME: entry.decision.decidedAt ?? "",
      BATCH_ID: entry.decision.batchId ?? "",
    };
  });
}

export const FULL_RECONCILIATION_HEADERS = [
  "RUN_ID",
  "RULE_ID",
  "RULE_CONFIG_HASH",
  "SOURCE_ROW_NUMBER",
  "ITEM_NO",
  "RAW_UPC",
  "NORMALIZED_UPC",
  "PRODUCT_CODE",
  "MATCH_OUTCOME",
  "MATCH_METHOD",
  "CURRENT_SIMPLE_INVENTORY",
  "PROPOSED_SIMPLE_INVENTORY",
  "CURRENT_AVAILABILITY",
  "PROPOSED_AVAILABILITY",
  "CURRENT_RESTOCK_MESSAGE",
  "PROPOSED_RESTOCK_MESSAGE",
  "CURRENT_DATAFEED",
  "PROPOSED_DATAFEED",
  "CURRENT_SHOPPING_FEED",
  "PROPOSED_SHOPPING_FEED",
  "CURRENT_DS_INV_MGT",
  "PROPOSED_DS_INV_MGT",
  "FIELDS_CHANGED",
  "TOTAL_QTY",
  "EXPECTED_DATE",
  "EXPECTED_DATE_SOURCES",
  "REVIEW_CLASS",
  "WARNING_CODES",
  "BLOCKER_CODES",
  "DECISION_STATUS",
  "DECISION_TIME",
  "BATCH_ID",
] as const;

export const EXCEPTION_HEADERS = [
  "SOURCE_ROW_NUMBER",
  "ITEM_NO",
  "PRODUCT_CODE",
  "SEVERITY",
  "REASON_CODES",
  "APPROVAL_ELIGIBILITY",
] as const;

// ---------- Miva MPN updates (same UPC, different SKU) ----------

export interface MivaMpnUpdateRow {
  PRODUCT_CODE: string;
  UPC: string;
  MIVA_MPN: string;
  MATCHED_VENDOR_SKU: string;
  MATCHED_SKU_QTY: string;
  OTHER_SKUS_SAME_UPC: string;
  WARNING: string;
  CURRENT_STATUS: string;
  PROPOSED_STATUS: string;
}

export const MIVA_MPN_UPDATE_HEADERS: (keyof MivaMpnUpdateRow)[] = [
  "PRODUCT_CODE",
  "UPC",
  "MIVA_MPN",
  "MATCHED_VENDOR_SKU",
  "MATCHED_SKU_QTY",
  "OTHER_SKUS_SAME_UPC",
  "WARNING",
  "CURRENT_STATUS",
  "PROPOSED_STATUS",
];

const SKU_REPLACED_CODES: WarningCode[] = ["VENDOR_SKU_REPLACED", "VENDOR_SKU_REPLACED_MPN_UNMATCHED"];

/**
 * One line per Miva product whose vendor file lists its UPC under more than one SKU, so the
 * Miva MPNs can be checked and fixed in one pass. The hub can't tell which SKU is current, so
 * every SKU is listed with its quantity. Rows blocked for another reason are included too
 * (they still carry the sibling details); the informational sibling rows are not, since the
 * matched row already lists them.
 */
export function toMivaMpnUpdateRows(rows: ReconciliationRow[]): MivaMpnUpdateRow[] {
  return sortForReview(rows.filter((r) => r.matchOutcome === "MATCHED" && r.skuSiblings)).map((r) => {
    const info = r.skuSiblings!;
    const code = r.warningCodes.find((c) => SKU_REPLACED_CODES.includes(c));
    return {
      PRODUCT_CODE: r.productCode ?? "",
      UPC: info.upc ?? "",
      MIVA_MPN: info.mivaMpn ?? "",
      MATCHED_VENDOR_SKU: info.rowSku ?? "",
      MATCHED_SKU_QTY: r.totalQtyRaw ?? "",
      OTHER_SKUS_SAME_UPC: info.siblings.map((s) => `${s.sku} (qty ${s.totalQtyRaw ?? "?"})`).join("; "),
      WARNING: code ?? r.blockerCodes.join(", "),
      CURRENT_STATUS: r.current.simpleInventory ?? "",
      PROPOSED_STATUS: r.proposed.simpleInventory ?? "",
    };
  });
}
