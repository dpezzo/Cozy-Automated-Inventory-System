// Domain types for the multi-vendor reconciliation rule engine.
// Kept free of any I/O, HTTP, or persistence concerns so the engine is
// independently testable and portable to a future worker process.

export interface WarehouseEvidence {
  /** Raw inventory quantity cell value, as text, e.g. "6" */
  invQtyRaw: string | null;
  /** Raw incoming date cell value, as text, e.g. "10/15/2026" */
  incomingDateRaw: string | null;
  /** Raw incoming quantity cell value, as text, e.g. "20" */
  incomingQtyRaw: string | null;
}

/** A per-location key in a vendor's `warehouses` breakdown -- not a closed set: only Olliix's adapter uses its own three codes (see OLLIIX_WAREHOUSE_CODES below). */
export type WarehouseCode = string;

/** Olliix's specific three warehouse codes -- used only by olliixParser.ts and Olliix-specific tests, not by the generic rule engine. */
export const OLLIIX_WAREHOUSE_CODES = ["WDC", "SD3", "SD2"] as const;

/** One raw vendor row, as read from that vendor's file by its own adapter (packages/server/src/vendor/). */
export interface VendorRawRow {
  /** 1-based row number in the source file, for traceability. */
  sourceRowNumber: number;
  itemNoRaw: string | null;
  /** Barcode-style identifier (UPC), for vendors matched via matchStrategy "upc-to-gtin" (Olliix, K&H). */
  upcRaw: string | null;
  /** SKU-style identifier, for vendors matched via matchStrategy "sku-to-mpn" (Gobi, FieldSheer/MobileWarming). */
  skuRaw?: string | null;
  descriptionRaw: string | null;
  totalQtyRaw: string | null;
  /** Vendor-reported product lifecycle text (e.g. Gobi's "Product Phase": Active / End of Life (EOL) / Discontinued). Optional: only vendors whose file carries such a column populate it; interpreted by productPhase.ts, never compared as a raw string. */
  productPhaseRaw?: string | null;
  /** Per-location incoming-date/quantity evidence. Optional: only Olliix's file has this concept -- every other vendor simply omits it, and the rule engine treats that as "no expected date" rather than an error. */
  warehouses?: Record<WarehouseCode, WarehouseEvidence>;
}

/** One raw Miva catalog row, as read from the snapshot CSV. */
export interface MivaRawRow {
  /** 1-based data row number in the CSV (header excluded), for traceability. */
  sourceRowNumber: number;
  productCode: string;
  productName: string;
  gtinRaw: string | null;
  mpnRaw: string | null;
  brandRaw: string | null;
  currentSimpleInventory: string;
  currentAvailability: string;
  currentRestockMessage: string;
  currentDataFeed: string;
  currentShoppingFeed: string;
  currentDsInvMgt: string;
  /** Miva's native active/inactive product flag ("1"/"0"). Informational only -- not used by matching or the rule engine. */
  active?: string;
  /** Custom field identifying this product's parent product code (for a Variant record). Informational only. */
  parentCode?: string;
  /** "Parent" (has variants), "Variant" (a parent's attribute combination), or blank/"Standard" for a normal product. Informational only -- not used by matching or the rule engine. */
  productType?: string;
  /** Storefront product page URL. For a Variant, this already resolves to its parent's page (optionally with a variant_select query string for deep-linking). Informational only. */
  productUrl?: string;
  /** The feed description custom field (*DF-PRODUCT_DESCRIPTION), plain text. Informational only; used by the Shopper Approved feed. */
  feedDescription?: string;
  /** The category-page short description custom field (*CAT-SHORT_PRODUCT_DESCRIPTION, code SHORTDESC). Informational only; used first by the Shopper Approved feed. */
  shortDescription?: string;
  /** Miva's native product price (PRICE), as text. Informational only; shown in the non-dropship report. */
  price?: string;
  /** Small preview image URL. Informational only. */
  thumbnailUrl?: string;
  /** Miva's native on-hand stock quantity (CURRENT_STOCK_LEVEL), as text. Informational only -- not used by matching or the rule engine. */
  currentStockLevel?: string;
  /** Miva's native inventory-tracking flag (product_inventory_active via the API; "1"/"0" in a manual CSV export), as text. Informational only -- not used by matching or the rule engine. */
  trackInventory?: string;
}

export interface NormalizedIdentifier {
  raw: string | null;
  normalized: string | null;
  valid: boolean;
  invalidReason?: "BLANK_UPC" | "NONNUMERIC_UPC" | "BLANK_GTIN" | "NONNUMERIC_GTIN" | "BLANK_VENDOR_SKU";
}

export type MatchOutcome =
  | "MATCHED"
  | "BLOCKED IDENTIFIER"
  | "BLOCKED DUPLICATE VENDOR KEY"
  | "BLOCKED AMBIGUOUS MIVA KEY"
  | "UNMATCHED - BRAND ELIGIBILITY UNKNOWN"
  | "MISSING - REVIEW REQUIRED"
  /** matchStrategy "upc-or-sku" only: UPC and SKU each resolved to exactly one Miva product, but not the same one. */
  | "BLOCKED IDENTIFIER MISMATCH"
  /** A vendor row sharing its UPC with another SKU in the same file, where that OTHER row is the one matched to Miva (VENDOR_SKU_REPLACED). Informational only: UNCHANGED, never approvable, never blocked. */
  | "SAME UPC - OTHER SKU MATCHED"
  /** Only ever synthesized on demand by Run Review's "Show all Miva products" toggle (runService.ts's listUntrackedBrandRows), never persisted to reconciliation_rows -- a brand-eligible Miva product with a blank tracked flag, not referenced by any vendor row this run. Purely informational: never blocked, never eligible for approval. */
  | "IN MIVA - NOT TRACKED";

export type ReviewClass = "CLEAN" | "WARNING" | "BLOCKED" | "UNCHANGED";

export type WarningCode =
  | "WAREHOUSE_TOTAL_MISMATCH"
  | "EXPECTED_DATE_CONFLICT"
  | "DATE_WITH_NONPOSITIVE_INCOMING_QTY"
  | "INCOMING_QTY_WITHOUT_DATE"
  | "AMBIGUOUS_INCOMING_DATE"
  /** A genuine vendor match against a Miva product whose DROPSHIP_INVENTORY_MANAGEMENT is blank -- forced to WARNING so it can't be bulk-approved as CLEAN. */
  | "MIVA_NOT_DROPSHIP_TRACKED"
  /** A genuine vendor match against a Miva product currently flagged NLA (the DROPSHIP_INVENTORY_MANAGEMENT field's literal value) -- approving would reactivate a deliberately-discontinued product. */
  | "MIVA_CURRENTLY_NLA"
  /** A genuine vendor match against a Miva product whose *status* field (simpleInventory) already says "NO LONGER AVAILABLE" -- a separate field from DROPSHIP_INVENTORY_MANAGEMENT/MIVA_CURRENTLY_NLA, and not implied by it: a product can be tracked ("1") and still have this status set. Without this check such a row resolves CLEAN (eligible for bulk approval) with no indication Miva already shows it discontinued. */
  | "MIVA_MARKED_DISCONTINUED"
  /** This row's matched Miva product is a Variant whose PARENT product is inactive. Informational, not a data error: a parent can go inactive because every other variant in the family is NLA/discontinued, even while this specific variant still shows stock -- Cale's call (2026-10) is to stop selling the whole family once the parent is inactive, so this flags that decision for review rather than silently approving a restock on a product line the business has chosen to retire. */
  | "MIVA_PARENT_INACTIVE"
  /** This vendor row matched several Miva products sharing the same identifier and the vendor opted into updating all of them (VendorRuleConfig.updateAllOnSharedKey). Informational: the same quantity is applied to every product that carries the identifier, so confirm they really are the same physical item. */
  | "SHARED_MIVA_KEY"
  /** The vendor file's lifecycle/phase text was non-blank but not recognizable as Active, End of Life, or Discontinued -- the row is treated as Active (normal stock rules) and flagged so a new/misspelled phase value never silently changes behavior. */
  | "UNRECOGNIZED_PRODUCT_PHASE"
  /** A live (not already NO LONGER AVAILABLE) Miva product for a phase-aware vendor that no longer appears in the vendor's file at all. Approving it sets NLA. */
  | "MISSING_FROM_VENDOR_PROPOSED_NLA"
  /** A live Miva product (Dropship Inventory Management 1 or 2) that no longer appears in the vendor's file, where the vendor has NOT said it's discontinued (no phase, or not on its discontinued list). Proposed NLA, approved row by row. */
  | "MISSING_FROM_VENDOR_UNCONFIRMED_NLA"
  /** The vendor file lists this row's UPC on one or more OTHER SKUs too (a SKU replaced while the old one still appears, e.g. BR54-0664 and BR54-0664N). Miva's MPN matched this row's SKU; the hub can't tell which SKU is current, so it always warns, with the other SKUs and their quantities in skuSiblings, so someone can confirm Miva's MPN (Cale, 2026-12-01: "every time"). */
  | "VENDOR_SKU_REPLACED"
  /** Same-UPC SKU group where Miva's MPN matches NONE of the SKUs, but the UPC matches one Miva product by GTIN. The row with the most stock is proposed (approval row by row); Miva's MPN needs updating to whichever SKU is current. */
  | "VENDOR_SKU_REPLACED_MPN_UNMATCHED"
  /** Miva's native "Track Inventory" is still on for this product but its stock is used up (0 or less). The vendor file drives it again so it can keep selling; flagged in Run Review and the report emails so someone turns tracking off in Miva. */
  | "MIVA_TRACKED_STOCK_EMPTY";

/** Other vendor-file rows that share this row's UPC under a different SKU (see VENDOR_SKU_REPLACED). */
export interface SkuSiblingInfo {
  /** The UPC the rows share, as the vendor wrote it. */
  upc: string | null;
  /** This row's own vendor SKU. */
  rowSku: string | null;
  /** The matched Miva product's MPN, as stored in Miva (null when there is none). */
  mivaMpn: string | null;
  /** The other rows in the vendor file with the same UPC. */
  siblings: { sku: string; totalQtyRaw: string | null }[];
}

export type BlockerCode =
  | "BLANK_UPC"
  | "NONNUMERIC_UPC"
  | "DUPLICATE_VENDOR_UPC"
  | "DUPLICATE_MIVA_GTIN"
  | "BLANK_VENDOR_SKU"
  | "DUPLICATE_VENDOR_SKU"
  | "DUPLICATE_MIVA_MPN"
  | "BLANK_TOTAL_QTY"
  | "NEGATIVE_TOTAL_QTY"
  | "INVALID_TOTAL_QTY"
  | "NO_MIVA_MATCH"
  | "UNKNOWN_MIVA_BRAND"
  | "MISSING_FROM_VENDOR"
  /** Olliix's historical name for this same code, kept only because it's baked into the immutable, read-only bake-off fixture bundle -- new vendors use MISSING_FROM_VENDOR. */
  | "MISSING_FROM_OLLIIX"
  /** matchStrategy "upc-or-sku" only: a vendor row's UPC and SKU each cleanly resolve to exactly one Miva product, but to two DIFFERENT products -- never silently trust one over the other. */
  | "IDENTIFIER_MISMATCH"
  /** A genuine vendor match against a Miva product with its native "Track Inventory" flag on and native stock above zero -- Cale stocks this product himself in his own warehouse, so it isn't actually dropshipped right now and the vendor's file must never drive its managed fields. Reverts to normal dropship reconciliation once that stock is used up (see MIVA_TRACKED_STOCK_EMPTY) or tracking is turned off. */
  | "MIVA_BUILT_IN_INVENTORY_TRACKED";

export interface ManagedValues {
  simpleInventory: string;
  availability: string;
  restockMessage: string;
  dataFeed: string;
  shoppingFeed: string;
  dsInvMgt: string;
}

export interface ExpectedDateResult {
  date: string | null; // MM/DD/YYYY, formatted
  sources: WarehouseCode[];
  conflict: boolean;
}

/** The full computed result for a single vendor source row or Miva-only "missing" row. */
export interface ReconciliationRow {
  /** Present for vendor-sourced rows; absent for Miva-only MISSING rows. */
  sourceRowNumber: number | null;
  itemNo: string | null;
  /** The raw matching identifier as read from the vendor file -- a UPC for barcode-matched vendors, a SKU for sku-matched vendors. Field name kept as "rawUpc" for compatibility with existing DB columns/reports/UI; holds whichever identifier that vendor actually matches on. */
  rawUpc: string | null;
  normalizedUpc: string | null;
  description: string | null;
  /** Pipe-joined when ambiguous, single value otherwise, null when no Miva product identified. */
  productCode: string | null;
  matchOutcome: MatchOutcome;
  reviewClass: ReviewClass;
  warningCodes: WarningCode[];
  blockerCodes: BlockerCode[];
  totalQtyRaw: string | null;
  expectedDate: string | null;
  expectedDateSources: WarehouseCode[];
  current: Partial<ManagedValues>;
  proposed: Partial<ManagedValues>;
  changed: boolean;
  /** True only for MATCHED rows with a valid, non-negative numeric total quantity. */
  isEligibleForApproval: boolean;
  /** The vendor file's lifecycle/phase text for this row, exactly as the vendor wrote it (e.g. "End of Life (EOL)"). Only present for vendor-sourced rows from a file that has a phase column; absent for every other vendor and for Miva-only rows. */
  productPhase?: string | null;
  /** Set only on rows in a same-UPC, different-SKU group (VENDOR_SKU_REPLACED and its informational siblings). Absent everywhere else. */
  skuSiblings?: SkuSiblingInfo | null;
  /** Set by the server after reconciliation (see standingApprovals.ts), never by reconcile(): what a standing approval of this row would cover, and the fingerprint a later run must match exactly for it to apply. Null/absent when the row can never carry one. */
  standingApproval?: StandingApprovalTarget | null;
}

/** The warning families a final approver can approve "for future runs" (Cale, 2026-12-02). */
export type StandingApprovalScope = "SHARED_MIVA_KEY" | "VENDOR_SKU_REPLACED";

export interface StandingApprovalTarget {
  vendorKey: string;
  scope: StandingApprovalScope;
  /** The normalized vendor identifier (UPC or SKU) the group hangs off. One standing approval per vendor + scope + groupKey. */
  groupKey: string;
  /** Everything that must stay identical: every product in the group with its Miva GTIN and MPN, plus (for a replaced SKU) the SKUs the vendor lists on the UPC. Quantities are deliberately excluded. */
  fingerprint: string;
  /** Plain-language list of what the approval covers, for display. */
  summary: string;
}

/** One vendor's full rule configuration. See packages/shared/src/vendorRegistry.ts for the actual per-vendor instances. */
export interface VendorRuleConfig {
  ruleId: string;
  vendorLabel: string;
  inStockThreshold: number;
  timezone: string;
  /** Miva-side filter: only Miva products in one of these brands are eligible matches. */
  brandAllowlist: string[];
  /** Which identifier pair this vendor matches on. "upc-to-gtin" reads row.upcRaw against Miva gtinRaw; "sku-to-mpn" reads row.skuRaw against Miva mpnRaw; "upc-or-sku" checks both independently (see reconcile.ts's reconcileDual) -- whichever resolves confidently is used, and a clean match on both to two different products is a hard block rather than a silent pick. */
  matchStrategy: "upc-to-gtin" | "sku-to-mpn" | "upc-or-sku";
  /** Blocker code for "Miva product missing from this vendor's file". Defaults to MISSING_FROM_VENDOR; Olliix pins its historical MISSING_FROM_OLLIIX to stay byte-identical with the immutable bake-off fixture bundle. */
  missingBlockerCode?: BlockerCode;
  /**
   * Opts a vendor into lifecycle-aware NLA handling. When set, a row whose
   * vendor-reported phase is End of Life or Discontinued and whose quantity is
   * BELOW this value is proposed as NLA (NO LONGER AVAILABLE) instead of
   * IN STOCK/SOLD OUT, and a live Miva product missing from the vendor file is
   * proposed as NLA (a WARNING needing explicit approval) instead of being a
   * hard block. At or above this value the normal inStockThreshold rule applies.
   * Unset (the default) leaves every existing vendor's behavior untouched.
   */
  discontinuedThreshold?: number;
  /**
   * When one vendor row matches SEVERAL Miva products sharing the same identifier (e.g. a heated
   * cat bowl and a heated dog bowl listed as two product codes with one MPN), update every one of
   * them instead of blocking the row as BLOCKED AMBIGUOUS MIVA KEY. Each product gets its own row
   * carrying a SHARED_MIVA_KEY warning. Only applies to single-identifier strategies (upc-to-gtin
   * / sku-to-mpn); unset/false keeps every existing vendor's behavior and hash untouched.
   */
  updateAllOnSharedKey?: boolean;
}
