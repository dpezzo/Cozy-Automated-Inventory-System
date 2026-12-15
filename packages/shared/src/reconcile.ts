import type {
  BlockerCode,
  ManagedValues,
  MatchOutcome,
  MivaRawRow,
  NormalizedIdentifier,
  VendorRawRow,
  VendorRuleConfig,
  ReconciliationRow,
  ReviewClass,
  SkuSiblingInfo,
  WarningCode,
} from "./types";
import { normalizeUpc, normalizeGtin, normalizeSku, isBrandAllowed } from "./normalize";
import { parseTotalQty, parseWarehouseQty } from "./quantity";
import { selectExpectedDate, type ParsedCalendarDate } from "./dateRules";
import { computeProposedManagedValues, managedValuesEqual, DS_INV_MGT_HIDDEN, DS_INV_MGT_NO_FEED } from "./managedValues";
import { interpretProductPhase, BROUGHT_BACK_PHASE } from "./productPhase";

function formatTotalQtyDisplay(raw: string | null): string | null {
  return raw;
}

function currentValuesFromMiva(row: MivaRawRow): Partial<ManagedValues> {
  return {
    simpleInventory: row.currentSimpleInventory,
    availability: row.currentAvailability,
    restockMessage: row.currentRestockMessage,
    dataFeed: row.currentDataFeed,
    shoppingFeed: row.currentShoppingFeed,
    dsInvMgt: row.currentDsInvMgt,
  };
}

function joinCodes(rows: MivaRawRow[]): string {
  return rows
    .map((r) => r.productCode)
    .sort((a, b) => a.localeCompare(b))
    .join("|");
}

function isMivaRowInactive(row: MivaRawRow): boolean {
  const v = (row.active ?? "").trim().toLowerCase();
  return v === "false" || v === "0";
}

/** Miva's native stock count for a product with inventory tracking on; null when tracking is off or the count is blank or unreadable. */
function trackedStock(row: MivaRawRow): "available" | "empty" | null {
  const trackingEnabled = ["1", "true"].includes((row.trackInventory ?? "").trim().toLowerCase());
  if (!trackingEnabled) return null;
  const stock = parseTotalQty(row.currentStockLevel);
  if (stock.kind === "negative") return "empty";
  if (stock.kind !== "valid") return null;
  return stock.value > 0 ? "available" : "empty";
}

/** True while Miva tracks this product and still has some on hand: Cale's own stock sells first, so the vendor's file must not drive it. */
function isNativelyTrackedWithStock(row: MivaRawRow): boolean {
  return trackedStock(row) === "available";
}

/**
 * Flags rows whose product is still tracked in Miva with nothing left, so someone turns
 * tracking off. The vendor file drives these rows as usual; a CLEAN one becomes a WARNING
 * so it is seen before approval.
 */
function flagTrackedStockEmpty(rows: ReconciliationRow[], mivaRows: MivaRawRow[]): void {
  const empty = new Set(mivaRows.filter((r) => trackedStock(r) === "empty").map((r) => r.productCode));
  if (empty.size === 0) return;
  for (const row of rows) {
    if (row.productCode === null || !empty.has(row.productCode)) continue;
    if (row.matchOutcome !== "MATCHED" && row.matchOutcome !== "MISSING - REVIEW REQUIRED") continue;
    row.warningCodes = [...row.warningCodes, "MIVA_TRACKED_STOCK_EMPTY"];
    if (row.reviewClass === "CLEAN") row.reviewClass = "WARNING";
  }
}

/**
 * Products whose DS_INV_MGT is "3" ("hide from warnings") are left out of the run
 * completely: they never become a row, never count as missing from the vendor, and
 * a vendor-file row that can only be matched to such a product is skipped silently
 * instead of showing up as an unmatched/blocked exception. Only products in this
 * vendor's brand scope count, so a "3" on some other brand's product can't swallow
 * an unrelated vendor row.
 */
function excludeHiddenProducts(
  vendorRows: VendorRawRow[],
  mivaRows: MivaRawRow[],
  config: VendorRuleConfig,
): { vendorRows: VendorRawRow[]; mivaRows: MivaRawRow[] } {
  const isHidden = (r: MivaRawRow) => r.currentDsInvMgt.trim() === DS_INV_MGT_HIDDEN;
  const hidden = mivaRows.filter((r) => isHidden(r) && isBrandAllowed(r.brandRaw, config.brandAllowlist));
  if (hidden.length === 0) return { vendorRows, mivaRows: mivaRows.filter((r) => !isHidden(r)) };

  const useSku = config.matchStrategy !== "upc-to-gtin";
  const useUpc = config.matchStrategy !== "sku-to-mpn";
  const keysOfMiva = (r: MivaRawRow): string[] => {
    const keys: string[] = [];
    if (useSku) {
      const k = normalizeSku(r.mpnRaw);
      if (k.valid) keys.push(`sku:${k.normalized}`);
    }
    if (useUpc) {
      const k = normalizeGtin(r.gtinRaw);
      if (k.valid) keys.push(`upc:${k.normalized}`);
    }
    return keys;
  };
  const keysOfVendor = (r: VendorRawRow): string[] => {
    const keys: string[] = [];
    if (useSku) {
      const k = normalizeSku(r.skuRaw ?? null);
      if (k.valid) keys.push(`sku:${k.normalized}`);
    }
    if (useUpc) {
      const k = normalizeUpc(r.upcRaw);
      if (k.valid) keys.push(`upc:${k.normalized}`);
    }
    return keys;
  };

  const hiddenKeys = new Set(hidden.flatMap(keysOfMiva));
  const visibleMiva = mivaRows.filter((r) => !isHidden(r));
  const visibleKeys = new Set(visibleMiva.flatMap(keysOfMiva));
  const visibleVendor = vendorRows.filter((r) => {
    const keys = keysOfVendor(r);
    return !(keys.some((k) => hiddenKeys.has(k)) && !keys.some((k) => visibleKeys.has(k)));
  });
  return { vendorRows: visibleVendor, mivaRows: visibleMiva };
}

/**
 * Decides IN STOCK / SOLD OUT / NLA for a valid-quantity vendor row. NLA only
 * exists for vendors that opt in via config.discontinuedThreshold: a row the
 * vendor reports as End of Life or Discontinued with fewer units than that
 * threshold is NLA; at or above it, the ordinary inStockThreshold rule applies
 * (so a discontinued product stays live while real inventory remains). An
 * unrecognized phase value is treated as Active but reported so it gets a
 * warning instead of silently changing behavior.
 */
function resolveStockStatus(
  row: VendorRawRow,
  quantity: number,
  config: VendorRuleConfig,
): { status: "IN STOCK" | "SOLD OUT" | "NLA"; unrecognizedPhase: boolean } {
  const normalStatus = quantity >= config.inStockThreshold ? "IN STOCK" : "SOLD OUT";
  if (config.discontinuedThreshold === undefined) return { status: normalStatus, unrecognizedPhase: false };
  const phase = interpretProductPhase(row.productPhaseRaw);
  if (phase === "END_OF_LIFE_OR_DISCONTINUED" && quantity < config.discontinuedThreshold) {
    return { status: "NLA", unrecognizedPhase: false };
  }
  return { status: normalStatus, unrecognizedPhase: phase === "UNRECOGNIZED" };
}

function buildProductCodeIndex(mivaRows: MivaRawRow[]): Map<string, MivaRawRow> {
  const index = new Map<string, MivaRawRow>();
  for (const row of mivaRows) index.set(row.productCode, row);
  return index;
}

/** Variant/parent families: a matched row whose PARENT product (by parentCode) is inactive, even though this specific variant may still show stock -- see MIVA_PARENT_INACTIVE's doc comment in types.ts. */
function hasInactiveParent(row: MivaRawRow, productCodeIndex: Map<string, MivaRawRow>): boolean {
  const parentCode = (row.parentCode ?? "").trim();
  if (!parentCode) return false;
  const parent = productCodeIndex.get(parentCode);
  return parent !== undefined && isMivaRowInactive(parent);
}

type MivaLookup =
  | { status: "none" }
  | { status: "unique"; match: MivaRawRow }
  | { status: "ambiguous"; matches: MivaRawRow[] }
  | { status: "excluded"; matches: MivaRawRow[] };

interface MivaIndex {
  applicableByKey: Map<string, MivaRawRow[]>;
  excludedByKey: Map<string, MivaRawRow[]>;
}

/**
 * Indexes Miva rows by whichever identifier this vendor matches on (GTIN for
 * upc-to-gtin vendors, MPN for sku-to-mpn vendors), split into brand-eligible
 * ("applicable") vs not, per the vendor's brandAllowlist.
 */
function buildMivaIndex(
  mivaRows: MivaRawRow[],
  allowlist: string[],
  getIdentifierRaw: (row: MivaRawRow) => string | null,
  normalizeFn: (raw: string | null | undefined) => NormalizedIdentifier,
): MivaIndex {
  const applicableByKey = new Map<string, MivaRawRow[]>();
  const excludedByKey = new Map<string, MivaRawRow[]>();

  for (const row of mivaRows) {
    const normalized = normalizeFn(getIdentifierRaw(row));
    if (!normalized.valid || normalized.normalized === null) continue;
    const applicable = isBrandAllowed(row.brandRaw, allowlist);
    const target = applicable ? applicableByKey : excludedByKey;
    const bucket = target.get(normalized.normalized);
    if (bucket) bucket.push(row);
    else target.set(normalized.normalized, [row]);
  }

  return { applicableByKey, excludedByKey };
}

function resolveMiva(index: MivaIndex, normalizedKey: string): MivaLookup {
  const applicable = index.applicableByKey.get(normalizedKey);
  if (applicable && applicable.length === 1) return { status: "unique", match: applicable[0]! };
  if (applicable && applicable.length > 1) return { status: "ambiguous", matches: applicable };

  const excluded = index.excludedByKey.get(normalizedKey);
  if (excluded && excluded.length > 0) return { status: "excluded", matches: excluded };

  return { status: "none" };
}

export interface ReconcileOptions {
  config: VendorRuleConfig;
  runDate: ParsedCalendarDate;
  /**
   * Normalized UPCs the vendor has separately told us are discontinued (Olliix's
   * emailed "Discontinued Items Notification"; its daily feed has no phase column).
   * Only meaningful for a vendor with config.discontinuedThreshold set. When
   * provided (even empty), a feed row with a listed UPC is treated as
   * Discontinued, and a live Miva product missing from the feed is proposed as
   * NLA only if its UPC is listed -- every other missing product keeps the hard
   * block. When omitted (Gobi, whose feed carries its own phase), behavior is unchanged.
   */
  discontinuedUpcs?: ReadonlySet<string>;
  /**
   * Normalized identifiers (UPC and/or SKU, whichever the vendor is matched on) that
   * someone chose to "Bring back" on the Discontinued List page. A vendor row with one
   * of them is treated as Active whatever its own phase column or the discontinued list
   * says, and a missing Miva product with one is never proposed as NLA (it keeps the
   * ordinary missing-from-vendor block). Omitted = nothing brought back.
   */
  broughtBackKeys?: ReadonlySet<string>;
}

/** Phase text stamped on feed rows matched by the discontinued list; shown in Run Review and read by interpretProductPhase. */
export const DISCONTINUED_LIST_PHASE = "Discontinued (vendor list)";

/** Returns the vendor rows with brought-back products stamped Active, overriding any vendor or list phase. Originals are never mutated. */
function applyBroughtBack(vendorRows: VendorRawRow[], options: ReconcileOptions): VendorRawRow[] {
  const keys = options.broughtBackKeys;
  if (!keys || keys.size === 0 || options.config.discontinuedThreshold === undefined) return vendorRows;
  return vendorRows.map((row) => {
    const upc = normalizeUpc(row.upcRaw).normalized;
    const sku = normalizeSku(row.skuRaw ?? null).normalized;
    const broughtBack = (upc !== null && keys.has(upc)) || (sku !== null && keys.has(sku));
    return broughtBack ? { ...row, productPhaseRaw: BROUGHT_BACK_PHASE } : row;
  });
}

/** Returns the vendor rows with the discontinued-list phase applied; the originals are never mutated, and a row that already carries its own phase keeps it. */
function applyDiscontinuedList(vendorRows: VendorRawRow[], options: ReconcileOptions): VendorRawRow[] {
  const listed = options.discontinuedUpcs;
  if (!listed || listed.size === 0 || options.config.discontinuedThreshold === undefined) return vendorRows;
  return vendorRows.map((row) => {
    if ((row.productPhaseRaw ?? "").trim() !== "") return row;
    const upc = normalizeUpc(row.upcRaw).normalized;
    return upc !== null && listed.has(upc) ? { ...row, productPhaseRaw: DISCONTINUED_LIST_PHASE } : row;
  });
}

// ---------------------------------------------------------------------
// Same UPC, different SKU ("SKU replaced"). A vendor can replace a SKU but keep its UPC,
// and list both for a while (Olliix BR54-0664 qty 0 + BR54-0664N qty 791). Without this,
// "Both" blocks the whole group as DUPLICATE_VENDOR_UPC, and SKU matching quietly uses
// whichever SKU Miva still holds (a CLEAN Sold Out while the sibling has stock).
// Vendor-agnostic: needs only a UPC and a SKU on each row. The current row is chosen by
// what Miva's MPN says, never by quantity or by the shape of the SKU.
// ---------------------------------------------------------------------

type SkuSiblingRole =
  /** The row that drives the Miva product. `viaUpc` is true when Miva's MPN matched none of the SKUs and the product came from the UPC instead. */
  | { kind: "anchor"; code: WarningCode; info: SkuSiblingInfo; product: MivaRawRow; viaUpc: boolean }
  /** Another SKU in the group: informational only. */
  | { kind: "member"; product: MivaRawRow; info: SkuSiblingInfo };

function skuSiblingInfo(row: VendorRawRow, group: VendorRawRow[], mivaMpn: string | null): SkuSiblingInfo {
  return {
    upc: (row.upcRaw ?? "").trim() || null,
    rowSku: (row.skuRaw ?? "").trim() || null,
    mivaMpn,
    siblings: group
      .filter((r) => r !== row)
      .map((r) => ({ sku: (r.skuRaw ?? "").trim(), totalQtyRaw: formatTotalQtyDisplay(r.totalQtyRaw) })),
  };
}

/**
 * Finds groups of vendor rows sharing one UPC under pairwise-different SKUs and decides each
 * row's role. Groups it can't resolve safely (a row without a SKU, a repeated SKU, a SKU that
 * hits several Miva products, or no Miva product at all) are left out, so those rows keep the
 * ordinary duplicate / no-match handling.
 */
function analyzeSkuSiblings(vendorRows: VendorRawRow[], mivaRows: MivaRawRow[], config: VendorRuleConfig): Map<VendorRawRow, SkuSiblingRole> {
  const roles = new Map<VendorRawRow, SkuSiblingRole>();
  const byUpc = new Map<string, VendorRawRow[]>();
  for (const row of vendorRows) {
    const upc = normalizeUpc(row.upcRaw);
    if (!upc.valid || upc.normalized === null) continue;
    const bucket = byUpc.get(upc.normalized);
    if (bucket) bucket.push(row);
    else byUpc.set(upc.normalized, [row]);
  }
  if (![...byUpc.values()].some((g) => g.length > 1)) return roles;

  const mpnIndex = buildMivaIndex(mivaRows, config.brandAllowlist, (r) => r.mpnRaw, normalizeSku);
  const gtinIndex = buildMivaIndex(mivaRows, config.brandAllowlist, (r) => r.gtinRaw, normalizeGtin);

  for (const [upc, group] of byUpc) {
    if (group.length < 2) continue;
    const skus = group.map((r) => normalizeSku(r.skuRaw ?? null));
    if (skus.some((s) => !s.valid || s.normalized === null)) continue;
    if (new Set(skus.map((s) => s.normalized)).size !== group.length) continue; // repeated SKU: a real duplicate

    const lookups = skus.map((s) => resolveMiva(mpnIndex, s.normalized!));
    if (lookups.some((l) => l.status === "ambiguous")) continue;
    const anchorIdx = lookups.flatMap((l, i) => (l.status === "unique" ? [i] : []));

    if (anchorIdx.length > 0) {
      const first = lookups[anchorIdx[0]!] as { status: "unique"; match: MivaRawRow };
      group.forEach((row, i) => {
        const lookup = lookups[i]!;
        if (lookup.status === "unique") {
          roles.set(row, { kind: "anchor", code: "VENDOR_SKU_REPLACED", info: skuSiblingInfo(row, group, lookup.match.mpnRaw), product: lookup.match, viaUpc: false });
        } else {
          roles.set(row, { kind: "member", product: first.match, info: skuSiblingInfo(row, group, first.match.mpnRaw) });
        }
      });
      continue;
    }

    // Miva's MPN matches none of the SKUs. Fall back to the UPC: if it names exactly one
    // Miva product, the row with the most stock drives it (as a warning, approved row by row).
    const byGtin = resolveMiva(gtinIndex, upc);
    if (byGtin.status !== "unique") continue;
    let best = 0;
    let bestQty = -1;
    group.forEach((row, i) => {
      const qty = parseTotalQty(row.totalQtyRaw);
      if (qty.kind === "valid" && qty.value > bestQty) {
        best = i;
        bestQty = qty.value;
      }
    });
    group.forEach((row, i) => {
      const info = skuSiblingInfo(row, group, byGtin.match.mpnRaw);
      roles.set(
        row,
        i === best
          ? { kind: "anchor", code: "VENDOR_SKU_REPLACED_MPN_UNMATCHED", info, product: byGtin.match, viaUpc: true }
          : { kind: "member", product: byGtin.match, info },
      );
    });
  }
  return roles;
}

/** Informational row for a SKU whose same-UPC sibling is the one matched to Miva. */
function skuSiblingMemberRow(row: VendorRawRow, rawIdentifier: string | null, normalizedKey: string | null, role: Extract<SkuSiblingRole, { kind: "member" }>): ReconciliationRow {
  return {
    sourceRowNumber: row.sourceRowNumber,
    itemNo: row.itemNoRaw,
    rawUpc: rawIdentifier,
    normalizedUpc: normalizedKey,
    description: row.descriptionRaw,
    productCode: role.product.productCode,
    matchOutcome: "SAME UPC - OTHER SKU MATCHED",
    reviewClass: "UNCHANGED",
    warningCodes: [],
    blockerCodes: [],
    totalQtyRaw: formatTotalQtyDisplay(row.totalQtyRaw),
    expectedDate: null,
    expectedDateSources: [],
    current: currentValuesFromMiva(role.product),
    proposed: {},
    changed: false,
    isEligibleForApproval: false,
    skuSiblings: role.info,
  };
}

/**
 * Marks the matched row of a same-UPC group. Always a WARNING (even when nothing changes),
 * so a person confirms Miva's MPN every run while the vendor lists several SKUs for one UPC.
 * A row blocked for its own reason (bad quantity, Miva tracking) stays blocked.
 */
function applySkuSiblingWarnings(results: ReconciliationRow[], vendorRows: VendorRawRow[], roles: Map<VendorRawRow, SkuSiblingRole>): void {
  if (roles.size === 0) return;
  const anchorBySource = new Map<number, Extract<SkuSiblingRole, { kind: "anchor" }>>();
  for (const row of vendorRows) {
    const role = roles.get(row);
    if (role?.kind === "anchor") anchorBySource.set(row.sourceRowNumber, role);
  }
  for (const r of results) {
    if (r.sourceRowNumber === null || r.matchOutcome !== "MATCHED") continue;
    const role = anchorBySource.get(r.sourceRowNumber);
    if (!role) continue;
    r.skuSiblings = role.info;
    if (r.reviewClass === "BLOCKED") continue;
    r.warningCodes = [...r.warningCodes, role.code];
    r.reviewClass = "WARNING";
    r.isEligibleForApproval = true;
  }
}

export interface ReconcileResult {
  rows: ReconciliationRow[];
}

/** Product codes in a run that need Miva's inventory tracking turned off (see MIVA_TRACKED_STOCK_EMPTY). */
export function trackedStockEmptyProducts(rows: ReconciliationRow[]): string[] {
  const codes = rows.filter((r) => r.warningCodes.includes("MIVA_TRACKED_STOCK_EMPTY")).map((r) => r.productCode!);
  return [...new Set(codes)].sort((a, b) => a.localeCompare(b));
}

/**
 * Runs the full reconciliation engine over one vendor's raw parsed rows and
 * produces one ReconciliationRow per vendor row plus one per Miva product
 * that is absent from the vendor file. Pure function: no I/O, no
 * persistence. Matching is strategy-driven (config.matchStrategy): barcode
 * vendors (Olliix, K&H) match UPC-to-GTIN; SKU vendors (Gobi,
 * FieldSheer/MobileWarming) match SKU-to-MPN. Everything else (quantity
 * threshold, managed-value diffing, review-class assignment) is identical
 * regardless of vendor.
 */
export function reconcile(rawVendorRows: VendorRawRow[], mivaRows: MivaRawRow[], options: ReconcileOptions): ReconcileResult {
  const vendorRows = applyBroughtBack(applyDiscontinuedList(rawVendorRows, options), options);
  const visible = excludeHiddenProducts(vendorRows, mivaRows, options.config);
  const result = reconcileCore(visible.vendorRows, visible.mivaRows, options);
  flagTrackedStockEmpty(result.rows, visible.mivaRows);
  // Carry the vendor-reported phase onto each vendor-sourced row for display in Run Review.
  // Done once here (not at every row-construction site) and only when the vendor actually
  // supplied one, so rows for vendors without a phase column are byte-identical to before.
  const phaseBySourceRow = new Map<number, string>();
  for (const row of vendorRows) {
    const phase = (row.productPhaseRaw ?? "").trim();
    if (phase !== "") phaseBySourceRow.set(row.sourceRowNumber, phase);
  }
  if (phaseBySourceRow.size > 0) {
    for (const row of result.rows) {
      const phase = row.sourceRowNumber === null ? undefined : phaseBySourceRow.get(row.sourceRowNumber);
      if (phase !== undefined) row.productPhase = phase;
    }
  }
  return result;
}

function reconcileCore(vendorRows: VendorRawRow[], mivaRows: MivaRawRow[], options: ReconcileOptions): ReconcileResult {
  // "upc-or-sku" is handled entirely separately (see reconcileDual below),
  // deliberately NOT woven into the single-identifier logic that follows --
  // that logic is exercised byte-for-byte by the frozen bake-off fixture
  // bundle (fixture.test.ts), so it's left completely untouched rather than
  // refactored to share code with the new, more intricate dual-identifier
  // path. A little duplication here is the safer trade.
  if (options.config.matchStrategy === "upc-or-sku") return reconcileDual(vendorRows, mivaRows, options);

  const { config, runDate } = options;
  const isSkuVendor = config.matchStrategy === "sku-to-mpn";

  const vendorNormalize = isSkuVendor ? normalizeSku : normalizeUpc;
  const mivaNormalize = isSkuVendor ? normalizeSku : normalizeGtin;
  const getVendorIdentifierRaw = (row: VendorRawRow): string | null => (isSkuVendor ? (row.skuRaw ?? null) : row.upcRaw);
  const getMivaIdentifierRaw = (row: MivaRawRow): string | null => (isSkuVendor ? row.mpnRaw : row.gtinRaw);
  const duplicateVendorCode: BlockerCode = isSkuVendor ? "DUPLICATE_VENDOR_SKU" : "DUPLICATE_VENDOR_UPC";
  const duplicateMivaCode: BlockerCode = isSkuVendor ? "DUPLICATE_MIVA_MPN" : "DUPLICATE_MIVA_GTIN";

  const index = buildMivaIndex(mivaRows, config.brandAllowlist, getMivaIdentifierRaw, mivaNormalize);
  const productCodeIndex = buildProductCodeIndex(mivaRows);
  const usedMivaKeys = new Set<string>();
  const skuRoles = analyzeSkuSiblings(vendorRows, mivaRows, config);

  // Pass 1: normalize vendor identifiers and find vendor-side duplicates.
  const normalized = vendorRows.map((row) => ({ row, key: vendorNormalize(getVendorIdentifierRaw(row)) }));
  const groups = new Map<string, typeof normalized>();
  for (const entry of normalized) {
    if (!entry.key.valid || entry.key.normalized === null) continue;
    const bucket = groups.get(entry.key.normalized);
    if (bucket) bucket.push(entry);
    else groups.set(entry.key.normalized, [entry]);
  }

  const results: ReconciliationRow[] = [];

  // Opt-in (config.updateAllOnSharedKey): a vendor row whose identifier matches SEVERAL Miva
  // products is fanned out into one entry per product, each treated as a unique match and
  // flagged SHARED_MIVA_KEY, instead of being blocked as ambiguous. A row that is itself a
  // duplicate within the vendor file stays blocked (that is a vendor data problem).
  type WorkEntry = (typeof normalized)[number] & { forced?: MivaRawRow; shared?: boolean };
  const work: WorkEntry[] = [];
  for (const entry of normalized) {
    const role = skuRoles.get(entry.row);
    if (role?.kind === "anchor") {
      work.push({ ...entry, forced: role.product });
      continue;
    }
    if (config.updateAllOnSharedKey && entry.key.valid && entry.key.normalized !== null && (groups.get(entry.key.normalized)?.length ?? 0) === 1) {
      const shared = resolveMiva(index, entry.key.normalized);
      if (shared.status === "ambiguous") {
        for (const m of shared.matches) work.push({ ...entry, forced: m, shared: true });
        continue;
      }
    }
    work.push(entry);
  }

  for (const entry of work) {
    const { row, key } = entry;
    const totalQtyRaw = formatTotalQtyDisplay(row.totalQtyRaw);
    const role = skuRoles.get(row);

    if (role?.kind === "member") {
      results.push(skuSiblingMemberRow(row, getVendorIdentifierRaw(row), key.normalized, role));
      continue;
    }

    if (!key.valid || key.normalized === null) {
      results.push({
        sourceRowNumber: row.sourceRowNumber,
        itemNo: row.itemNoRaw,
        rawUpc: getVendorIdentifierRaw(row),
        normalizedUpc: null,
        description: row.descriptionRaw,
        productCode: null,
        matchOutcome: "BLOCKED IDENTIFIER",
        reviewClass: "BLOCKED",
        warningCodes: [],
        blockerCodes: [key.invalidReason as BlockerCode],
        totalQtyRaw,
        expectedDate: null,
        expectedDateSources: [],
        current: {},
        proposed: {},
        changed: false,
        isEligibleForApproval: false,
      });
      continue;
    }

    const isDuplicateVendorKey = role?.kind !== "anchor" && (groups.get(key.normalized)?.length ?? 0) > 1;
    const lookup: MivaLookup = entry.forced ? { status: "unique", match: entry.forced } : resolveMiva(index, key.normalized);

    let productCode: string | null = null;
    let current: Partial<ManagedValues> = {};
    if (lookup.status === "unique") {
      productCode = lookup.match.productCode;
      current = currentValuesFromMiva(lookup.match);
      usedMivaKeys.add(key.normalized);
      // A same-UPC sibling can reach its product through the other identifier; mark the
      // product's own key too so pass 2 doesn't also report it missing.
      if (role?.kind === "anchor") {
        const ownKey = mivaNormalize(getMivaIdentifierRaw(lookup.match)).normalized;
        if (ownKey !== null) usedMivaKeys.add(ownKey);
      }
    } else if (lookup.status === "ambiguous") {
      productCode = joinCodes(lookup.matches);
      usedMivaKeys.add(key.normalized);
    } else if (lookup.status === "excluded") {
      productCode = joinCodes(lookup.matches);
      if (lookup.matches.length === 1) current = currentValuesFromMiva(lookup.matches[0]!);
    }

    if (isDuplicateVendorKey) {
      results.push({
        sourceRowNumber: row.sourceRowNumber,
        itemNo: row.itemNoRaw,
        rawUpc: getVendorIdentifierRaw(row),
        normalizedUpc: key.normalized,
        description: row.descriptionRaw,
        productCode,
        matchOutcome: "BLOCKED DUPLICATE VENDOR KEY",
        reviewClass: "BLOCKED",
        warningCodes: [],
        blockerCodes: [duplicateVendorCode],
        totalQtyRaw,
        expectedDate: null,
        expectedDateSources: [],
        current,
        proposed: {},
        changed: false,
        isEligibleForApproval: false,
      });
      continue;
    }

    if (lookup.status === "none" || lookup.status === "excluded") {
      const blocker: BlockerCode = lookup.status === "excluded" ? "UNKNOWN_MIVA_BRAND" : "NO_MIVA_MATCH";
      const outcome: MatchOutcome = "UNMATCHED - BRAND ELIGIBILITY UNKNOWN";
      results.push({
        sourceRowNumber: row.sourceRowNumber,
        itemNo: row.itemNoRaw,
        rawUpc: getVendorIdentifierRaw(row),
        normalizedUpc: key.normalized,
        description: row.descriptionRaw,
        productCode,
        matchOutcome: outcome,
        reviewClass: "BLOCKED",
        warningCodes: [],
        blockerCodes: [blocker],
        totalQtyRaw,
        expectedDate: null,
        expectedDateSources: [],
        current,
        proposed: {},
        changed: false,
        isEligibleForApproval: false,
      });
      continue;
    }

    if (lookup.status === "ambiguous") {
      results.push({
        sourceRowNumber: row.sourceRowNumber,
        itemNo: row.itemNoRaw,
        rawUpc: getVendorIdentifierRaw(row),
        normalizedUpc: key.normalized,
        description: row.descriptionRaw,
        productCode,
        matchOutcome: "BLOCKED AMBIGUOUS MIVA KEY",
        reviewClass: "BLOCKED",
        warningCodes: [],
        blockerCodes: [duplicateMivaCode],
        totalQtyRaw,
        expectedDate: null,
        expectedDateSources: [],
        current: {},
        proposed: {},
        changed: false,
        isEligibleForApproval: false,
      });
      continue;
    }

    // lookup.status === "unique": a genuine match. Before anything else, check whether
    // Miva's own native inventory tracking has already taken over this product (Cale
    // stocks it himself right now) -- if so, the vendor's quantity is irrelevant and this
    // is a hard block, not a quantity/date/warning concern.
    if (isNativelyTrackedWithStock(lookup.match)) {
      results.push({
        sourceRowNumber: row.sourceRowNumber,
        itemNo: row.itemNoRaw,
        rawUpc: getVendorIdentifierRaw(row),
        normalizedUpc: key.normalized,
        description: row.descriptionRaw,
        productCode,
        matchOutcome: "MATCHED",
        reviewClass: "BLOCKED",
        warningCodes: [],
        blockerCodes: ["MIVA_BUILT_IN_INVENTORY_TRACKED"],
        totalQtyRaw,
        expectedDate: null,
        expectedDateSources: [],
        current,
        proposed: {},
        changed: false,
        isEligibleForApproval: false,
      });
      continue;
    }

    // Apply quantity + date rules.
    const totalQty = parseTotalQty(row.totalQtyRaw);
    if (totalQty.kind !== "valid") {
      const blocker: BlockerCode =
        totalQty.kind === "blank"
          ? "BLANK_TOTAL_QTY"
          : totalQty.kind === "negative"
            ? "NEGATIVE_TOTAL_QTY"
            : "INVALID_TOTAL_QTY";
      results.push({
        sourceRowNumber: row.sourceRowNumber,
        itemNo: row.itemNoRaw,
        rawUpc: getVendorIdentifierRaw(row),
        normalizedUpc: key.normalized,
        description: row.descriptionRaw,
        productCode,
        matchOutcome: "MATCHED",
        reviewClass: "BLOCKED",
        warningCodes: [],
        blockerCodes: [blocker],
        totalQtyRaw,
        expectedDate: null,
        expectedDateSources: [],
        current,
        proposed: {},
        changed: false,
        isEligibleForApproval: false,
      });
      continue;
    }

    const { status, unrecognizedPhase } = resolveStockStatus(row, totalQty.value, config);

    const warnings: WarningCode[] = [];
    if (entry.shared) warnings.push("SHARED_MIVA_KEY");
    if (unrecognizedPhase) warnings.push("UNRECOGNIZED_PRODUCT_PHASE");

    // Matching no longer requires a non-blank DS_INV_MGT upstream (see
    // runService.ts) -- a genuine identifier+brand match against an
    // untracked or NLA Miva row must never silently resolve to CLEAN, since
    // approving it would either start tracking a product nobody's reviewed
    // or reactivate something deliberately marked discontinued.
    // These Miva-state warnings exist to stop a vendor row from silently starting to
    // track, or reactivating, something Miva has pulled. They don't apply when the row
    // itself proposes NLA: an already-correct NLA product must resolve UNCHANGED, and
    // one that merely needs its NLA fields tidied is an ordinary change.
    const dsInvMgt = (current.dsInvMgt ?? "").trim();
    if (status !== "NLA") {
      if (dsInvMgt === "") warnings.push("MIVA_NOT_DROPSHIP_TRACKED");
      else if (dsInvMgt === "NLA") warnings.push("MIVA_CURRENTLY_NLA");
    }

    // Independent of the tracked-flag checks above: a product can be
    // properly tracked ("1") and still have its separate status field
    // already set to NO LONGER AVAILABLE (e.g. set by hand, or mid
    // transition) -- without this, such a row resolves CLEAN with no
    // indication Miva already shows it discontinued.
    if (status !== "NLA") {
      if ((current.simpleInventory ?? "").trim() === "NO LONGER AVAILABLE") warnings.push("MIVA_MARKED_DISCONTINUED");

      if (hasInactiveParent(lookup.match, productCodeIndex)) warnings.push("MIVA_PARENT_INACTIVE");
    }

    let dateResult: { date: string | null; sources: string[]; conflict: boolean } = { date: null, sources: [], conflict: false };

    // Only vendors with a per-location incoming-date breakdown (Olliix today)
    // carry `warehouses` at all; every other vendor omits it and simply gets
    // no expected date / no warehouse-mismatch check, rather than an error.
    if (row.warehouses) {
      const componentQtys = Object.values(row.warehouses).map((w) => parseWarehouseQty(w.invQtyRaw));
      if (componentQtys.every((q) => q !== null)) {
        const sum = componentQtys.reduce((acc, q) => acc + (q as number), 0);
        if (sum !== totalQty.value) warnings.push("WAREHOUSE_TOTAL_MISMATCH");
      }

      const evaluated = selectExpectedDate(row.warehouses, runDate);
      dateResult = evaluated;
      warnings.push(...evaluated.warnings);
    }

    const proposed = computeProposedManagedValues(status, status === "SOLD OUT" ? dateResult.date : null, { feedExcluded: dsInvMgt === DS_INV_MGT_NO_FEED });
    const changed = !managedValuesEqual(current, proposed);

    let reviewClass: ReviewClass;
    if (!changed) reviewClass = "UNCHANGED";
    else if (warnings.length > 0) reviewClass = "WARNING";
    else reviewClass = "CLEAN";

    results.push({
      sourceRowNumber: row.sourceRowNumber,
      itemNo: row.itemNoRaw,
      rawUpc: getVendorIdentifierRaw(row),
      normalizedUpc: key.normalized,
      description: row.descriptionRaw,
      productCode,
      matchOutcome: "MATCHED",
      reviewClass,
      warningCodes: warnings,
      blockerCodes: [],
      totalQtyRaw,
      expectedDate: status === "SOLD OUT" ? dateResult.date : null,
      expectedDateSources: status === "SOLD OUT" ? dateResult.sources : [],
      current,
      proposed,
      changed,
      isEligibleForApproval: reviewClass === "CLEAN" || reviewClass === "WARNING",
    });
  }

  applySkuSiblingWarnings(results, vendorRows, skuRoles);

  // Pass 2: Miva products in the applicable, tracked population never
  // referenced by a successful or ambiguous vendor match are MISSING -
  // REVIEW REQUIRED. A blank DS_INV_MGT Miva row is excluded here even
  // though it's no longer excluded from matching (see pass 1 above) --
  // otherwise every brand-eligible, untracked product in the full catalog
  // would flood in as a fake "missing from vendor" row.
  const seenMissingKeys = new Set<string>();
  for (const row of mivaRows) {
    const normalized = mivaNormalize(getMivaIdentifierRaw(row));
    if (!normalized.valid || normalized.normalized === null) continue;
    if (row.currentDsInvMgt.trim() === "") continue;
    if (!isBrandAllowed(row.brandRaw, config.brandAllowlist)) continue;
    if (usedMivaKeys.has(normalized.normalized)) continue;
    seenMissingKeys.add(`${normalized.normalized}:${row.productCode}`);
  }

  for (const row of mivaRows) {
    const normalized = mivaNormalize(getMivaIdentifierRaw(row));
    if (!normalized.valid || normalized.normalized === null) continue;
    const key = `${normalized.normalized}:${row.productCode}`;
    if (!seenMissingKeys.has(key)) continue;

    const current = currentValuesFromMiva(row);
    if (isNativelyTrackedWithStock(row)) {
      results.push(trackedMissingRow(row, getMivaIdentifierRaw(row), normalized.normalized, current));
      continue;
    }
    // If Miva already shows this product as discontinued, there is nothing
    // to propose or review: the app never *sets* NO LONGER AVAILABLE based
    // on a missing vendor occurrence (DEV-001), but recognizing an
    // already-discontinued product as unchanged -- rather than reflagging
    // it as a review-required exception on every run -- asserts no new
    // information and keeps it out of the way once someone has already
    // made that call in Miva.
    const alreadyDiscontinued = (current.simpleInventory ?? "").trim() === "NO LONGER AVAILABLE";

    // A live product (Dropship Inventory Management 1 or 2; blank is skipped above and 3
    // never reaches reconcile) that has dropped out of the vendor's file is proposed as
    // NLA for every vendor, but only as a WARNING a person must approve row by row --
    // never a silent or bulk-approvable change (Darren, 2026-11-30; replaces the
    // original DEV-001 hard block). The warning code says whether the vendor itself
    // also called it discontinued (phase-aware vendor, and on the list where the vendor
    // sends one) or it simply vanished. A brought-back product keeps the hard block:
    // someone has said it's active, so vanishing from the file needs a human look.
    const broughtBack = options.broughtBackKeys?.has(normalized.normalized) ?? false;
    if (!alreadyDiscontinued && !broughtBack) {
      const vendorSaysDiscontinued =
        config.discontinuedThreshold !== undefined &&
        (options.discontinuedUpcs === undefined || options.discontinuedUpcs.has(normalized.normalized));
      results.push(
        missingProposedNlaRow(row, getMivaIdentifierRaw(row), normalized.normalized, current, vendorSaysDiscontinued),
      );
      continue;
    }

    results.push({
      sourceRowNumber: null,
      itemNo: null,
      rawUpc: getMivaIdentifierRaw(row),
      normalizedUpc: normalized.normalized,
      description: null,
      productCode: row.productCode,
      matchOutcome: "MISSING - REVIEW REQUIRED",
      reviewClass: alreadyDiscontinued ? "UNCHANGED" : "BLOCKED",
      warningCodes: [],
      blockerCodes: alreadyDiscontinued ? [] : [config.missingBlockerCode ?? "MISSING_FROM_VENDOR"],
      totalQtyRaw: null,
      expectedDate: null,
      expectedDateSources: [],
      current,
      proposed: alreadyDiscontinued ? current : {},
      changed: false,
      isEligibleForApproval: false,
    });
  }

  return { rows: results };
}

// ---------------------------------------------------------------------
// matchStrategy "upc-or-sku": checks UPC-to-GTIN and SKU-to-MPN
// independently on every row, rather than picking one identifier pair for
// the whole vendor. See reconcile()'s branch above for why this is a
// fully separate implementation instead of a refactor of the code above.
// ---------------------------------------------------------------------

type CombinedResolution =
  | { kind: "matched"; product: MivaRawRow }
  | { kind: "mismatch"; a: MivaRawRow; b: MivaRawRow }
  | { kind: "ambiguous"; candidates: MivaRawRow[] }
  | { kind: "excluded"; candidates: MivaRawRow[] }
  | { kind: "none" };

/**
 * Pass 2 row for a live Miva product missing from the vendor's file: proposes NO LONGER
 * AVAILABLE as a WARNING (row-by-row approval only, never "Approve all clean").
 * MISSING_FROM_VENDOR_PROPOSED_NLA when the vendor also says it's discontinued;
 * MISSING_FROM_VENDOR_UNCONFIRMED_NLA when it just vanished from the file.
 */
function missingProposedNlaRow(
  row: MivaRawRow,
  rawIdentifier: string | null,
  normalizedKey: string | null,
  current: Partial<ManagedValues>,
  vendorSaysDiscontinued: boolean,
): ReconciliationRow {
  const proposed = computeProposedManagedValues("NLA", null, { feedExcluded: (current.dsInvMgt ?? "").trim() === DS_INV_MGT_NO_FEED });
  return {
    sourceRowNumber: null,
    itemNo: null,
    rawUpc: rawIdentifier,
    normalizedUpc: normalizedKey,
    description: null,
    productCode: row.productCode,
    matchOutcome: "MISSING - REVIEW REQUIRED",
    reviewClass: "WARNING",
    warningCodes: [vendorSaysDiscontinued ? "MISSING_FROM_VENDOR_PROPOSED_NLA" : "MISSING_FROM_VENDOR_UNCONFIRMED_NLA"],
    blockerCodes: [],
    totalQtyRaw: null,
    expectedDate: null,
    expectedDateSources: [],
    current,
    proposed,
    changed: !managedValuesEqual(current, proposed),
    isEligibleForApproval: true,
  };
}

/**
 * Pass 2 row for a product missing from the vendor's file that Miva's own inventory
 * tracking controls: its absence from the file says nothing about its stock, so nothing is
 * proposed. Same blocker as a tracked product that IS in the file.
 */
function trackedMissingRow(
  row: MivaRawRow,
  rawIdentifier: string | null,
  normalizedKey: string | null,
  current: Partial<ManagedValues>,
): ReconciliationRow {
  return {
    sourceRowNumber: null,
    itemNo: null,
    rawUpc: rawIdentifier,
    normalizedUpc: normalizedKey,
    description: null,
    productCode: row.productCode,
    matchOutcome: "MISSING - REVIEW REQUIRED",
    reviewClass: "BLOCKED",
    warningCodes: [],
    blockerCodes: ["MIVA_BUILT_IN_INVENTORY_TRACKED"],
    totalQtyRaw: null,
    expectedDate: null,
    expectedDateSources: [],
    current,
    proposed: {},
    changed: false,
    isEligibleForApproval: false,
  };
}

function candidatesOf(lookup: MivaLookup): MivaRawRow[] {
  if (lookup.status === "unique") return [lookup.match];
  if (lookup.status === "ambiguous" || lookup.status === "excluded") return lookup.matches;
  return [];
}

/**
 * Combines an independent UPC-to-GTIN lookup and SKU-to-MPN lookup for the
 * same vendor row into one resolution. The guiding rule: a lookup that
 * resolved to exactly one brand-eligible product is "confident" -- it wins
 * over a blank/no-match/ambiguous/wrong-brand result from the other side,
 * EXCEPT when both sides are independently confident and disagree, which is
 * never silently resolved (see IDENTIFIER_MISMATCH). Two independently
 * ambiguous results are combined by intersecting their candidate sets --
 * this is what lets a SKU disambiguate a Miva catalog with a duplicated
 * UPC (or vice versa) instead of leaving it blocked.
 */
function combineIdentifierLookups(a: MivaLookup, b: MivaLookup): CombinedResolution {
  if (a.status === "unique" && b.status === "unique") {
    return a.match.productCode === b.match.productCode ? { kind: "matched", product: a.match } : { kind: "mismatch", a: a.match, b: b.match };
  }
  if (a.status === "unique") return { kind: "matched", product: a.match };
  if (b.status === "unique") return { kind: "matched", product: b.match };

  if (a.status === "ambiguous" && b.status === "ambiguous") {
    const bCodes = new Set(b.matches.map((m) => m.productCode));
    const intersection = a.matches.filter((m) => bCodes.has(m.productCode));
    if (intersection.length === 1) return { kind: "matched", product: intersection[0]! };
    return { kind: "ambiguous", candidates: [...a.matches, ...b.matches] };
  }

  const candidates = [...candidatesOf(a), ...candidatesOf(b)];
  if (candidates.length === 0) return { kind: "none" };
  const anyAmbiguous = a.status === "ambiguous" || b.status === "ambiguous";
  return anyAmbiguous ? { kind: "ambiguous", candidates } : { kind: "excluded", candidates };
}

function dualBlockedRow(
  row: VendorRawRow,
  rawUpc: string | null,
  rawSku: string | null,
  normalizedKey: string | null,
  matchOutcome: MatchOutcome,
  blockerCodes: BlockerCode[],
  productCode: string | null = null,
  current: Partial<ManagedValues> = {},
): ReconciliationRow {
  return {
    sourceRowNumber: row.sourceRowNumber,
    itemNo: row.itemNoRaw,
    rawUpc: rawUpc && rawUpc.trim() !== "" ? rawUpc : rawSku,
    normalizedUpc: normalizedKey,
    description: row.descriptionRaw,
    productCode,
    matchOutcome,
    reviewClass: "BLOCKED",
    warningCodes: [],
    blockerCodes,
    totalQtyRaw: formatTotalQtyDisplay(row.totalQtyRaw),
    expectedDate: null,
    expectedDateSources: [],
    current,
    proposed: {},
    changed: false,
    isEligibleForApproval: false,
  };
}

/** Same quantity/date/warning tail as the single-identifier path's final "lookup.status === unique" branch (reconcile() above, lines ~249-336) -- intentionally duplicated rather than shared, per this section's header comment. */
function buildDualMatchedRow(
  row: VendorRawRow,
  rawUpc: string | null,
  rawSku: string | null,
  normalizedKey: string | null,
  product: MivaRawRow,
  config: VendorRuleConfig,
  runDate: ParsedCalendarDate,
  productCodeIndex: Map<string, MivaRawRow>,
): ReconciliationRow {
  const totalQtyRaw = formatTotalQtyDisplay(row.totalQtyRaw);
  const productCode = product.productCode;
  const current = currentValuesFromMiva(product);

  // See the identical check + comment in reconcile()'s single-identifier path above --
  // Miva's own native inventory tracking takes priority over the vendor's quantity entirely.
  if (isNativelyTrackedWithStock(product)) {
    return dualBlockedRow(row, rawUpc, rawSku, normalizedKey, "MATCHED", ["MIVA_BUILT_IN_INVENTORY_TRACKED"], productCode, current);
  }

  const totalQty = parseTotalQty(row.totalQtyRaw);
  if (totalQty.kind !== "valid") {
    const blocker: BlockerCode =
      totalQty.kind === "blank" ? "BLANK_TOTAL_QTY" : totalQty.kind === "negative" ? "NEGATIVE_TOTAL_QTY" : "INVALID_TOTAL_QTY";
    return dualBlockedRow(row, rawUpc, rawSku, normalizedKey, "MATCHED", [blocker], productCode, current);
  }

  // Same phase/Discontinued-threshold rule as the single-identifier path (resolveStockStatus):
  // a discontinued row (vendor phase, Olliix list, not brought back) below the threshold is NLA.
  // Before 2026-11-30 this path only ever chose IN STOCK / SOLD OUT, so a "Both"-matched vendor
  // (Olliix) never got NLA for listed products.
  const { status, unrecognizedPhase } = resolveStockStatus(row, totalQty.value, config);
  const warnings: WarningCode[] = [];
  if (unrecognizedPhase) warnings.push("UNRECOGNIZED_PRODUCT_PHASE");

  // Miva-state warnings guard against reactivating/starting to track something; they don't
  // apply when the row itself proposes NLA (same as the single-identifier path).
  const dsInvMgt = (current.dsInvMgt ?? "").trim();
  if (status !== "NLA") {
    if (dsInvMgt === "") warnings.push("MIVA_NOT_DROPSHIP_TRACKED");
    else if (dsInvMgt === "NLA") warnings.push("MIVA_CURRENTLY_NLA");
    // See the identical check + comment in reconcile()'s single-identifier
    // path above -- independent of the tracked-flag checks, since a product
    // can be tracked ("1") and still have this status set separately.
    if ((current.simpleInventory ?? "").trim() === "NO LONGER AVAILABLE") warnings.push("MIVA_MARKED_DISCONTINUED");

    if (hasInactiveParent(product, productCodeIndex)) warnings.push("MIVA_PARENT_INACTIVE");
  }

  let dateResult: { date: string | null; sources: string[]; conflict: boolean } = { date: null, sources: [], conflict: false };
  if (row.warehouses) {
    const componentQtys = Object.values(row.warehouses).map((w) => parseWarehouseQty(w.invQtyRaw));
    if (componentQtys.every((q) => q !== null)) {
      const sum = componentQtys.reduce((acc, q) => acc + (q as number), 0);
      if (sum !== totalQty.value) warnings.push("WAREHOUSE_TOTAL_MISMATCH");
    }
    const evaluated = selectExpectedDate(row.warehouses, runDate);
    dateResult = evaluated;
    warnings.push(...evaluated.warnings);
  }

  const proposed = computeProposedManagedValues(status, status === "SOLD OUT" ? dateResult.date : null, { feedExcluded: dsInvMgt === DS_INV_MGT_NO_FEED });
  const changed = !managedValuesEqual(current, proposed);

  let reviewClass: ReviewClass;
  if (!changed) reviewClass = "UNCHANGED";
  else if (warnings.length > 0) reviewClass = "WARNING";
  else reviewClass = "CLEAN";

  return {
    sourceRowNumber: row.sourceRowNumber,
    itemNo: row.itemNoRaw,
    rawUpc: rawUpc && rawUpc.trim() !== "" ? rawUpc : rawSku,
    normalizedUpc: normalizedKey,
    description: row.descriptionRaw,
    productCode,
    matchOutcome: "MATCHED",
    reviewClass,
    warningCodes: warnings,
    blockerCodes: [],
    totalQtyRaw,
    expectedDate: status === "SOLD OUT" ? dateResult.date : null,
    expectedDateSources: status === "SOLD OUT" ? dateResult.sources : [],
    current,
    proposed,
    changed,
    isEligibleForApproval: reviewClass === "CLEAN" || reviewClass === "WARNING",
  };
}

function reconcileDual(vendorRows: VendorRawRow[], mivaRows: MivaRawRow[], options: ReconcileOptions): ReconcileResult {
  const { config, runDate } = options;

  const productCodeIndex = buildProductCodeIndex(mivaRows);
  const upcIndex = buildMivaIndex(mivaRows, config.brandAllowlist, (r) => r.gtinRaw, normalizeGtin);
  const skuIndex = buildMivaIndex(mivaRows, config.brandAllowlist, (r) => r.mpnRaw, normalizeSku);

  // Vendor-file-side duplicate detection runs independently per identifier
  // column -- a row can be blocked for a duplicated SKU even if its UPC is
  // perfectly unique, and vice versa.
  const upcCounts = new Map<string, number>();
  const skuCounts = new Map<string, number>();
  for (const row of vendorRows) {
    const upcKey = normalizeUpc(row.upcRaw);
    if (upcKey.valid && upcKey.normalized) upcCounts.set(upcKey.normalized, (upcCounts.get(upcKey.normalized) ?? 0) + 1);
    const skuKey = normalizeSku(row.skuRaw ?? null);
    if (skuKey.valid && skuKey.normalized) skuCounts.set(skuKey.normalized, (skuCounts.get(skuKey.normalized) ?? 0) + 1);
  }

  const results: ReconciliationRow[] = [];
  const usedProductCodes = new Set<string>();
  const skuRoles = analyzeSkuSiblings(vendorRows, mivaRows, config);

  for (const row of vendorRows) {
    const upcKey = normalizeUpc(row.upcRaw);
    const skuKey = normalizeSku(row.skuRaw ?? null);
    const upcPresent = upcKey.valid && upcKey.normalized !== null;
    const skuPresent = skuKey.valid && skuKey.normalized !== null;

    if (!upcPresent && !skuPresent) {
      const reasons = [upcKey.invalidReason, skuKey.invalidReason].filter(Boolean) as BlockerCode[];
      results.push(dualBlockedRow(row, row.upcRaw, row.skuRaw ?? null, null, "BLOCKED IDENTIFIER", reasons));
      continue;
    }

    const dupBlockers: BlockerCode[] = [];
    const role = skuRoles.get(row);
    // A same-UPC group under different SKUs is a SKU replacement, not a duplicate (see analyzeSkuSiblings).
    if (upcPresent && !role && (upcCounts.get(upcKey.normalized!) ?? 0) > 1) dupBlockers.push("DUPLICATE_VENDOR_UPC");
    if (skuPresent && (skuCounts.get(skuKey.normalized!) ?? 0) > 1) dupBlockers.push("DUPLICATE_VENDOR_SKU");

    const upcLookup: MivaLookup = upcPresent ? resolveMiva(upcIndex, upcKey.normalized!) : { status: "none" };
    const skuLookup: MivaLookup = skuPresent ? resolveMiva(skuIndex, skuKey.normalized!) : { status: "none" };
    const combined: CombinedResolution =
      role?.kind === "anchor" && role.viaUpc ? { kind: "matched", product: role.product } : combineIdentifierLookups(upcLookup, skuLookup);
    const normalizedKey = upcPresent ? upcKey.normalized : skuKey.normalized;

    // Every Miva product either lookup touched -- matched, disagreeing,
    // ambiguous, or wrong-brand -- counts as "referenced by this run" for
    // pass 2's missing-scan, regardless of whether the row itself ends up
    // blocked (e.g. for a duplicate vendor key below). Matches the
    // single-identifier path's precedent: it marks usedMivaKeys from the
    // lookup before ever checking for a duplicate vendor key.
    for (const candidate of [...candidatesOf(upcLookup), ...candidatesOf(skuLookup)]) {
      usedProductCodes.add(candidate.productCode);
    }

    if (role?.kind === "member") {
      usedProductCodes.add(role.product.productCode);
      results.push(skuSiblingMemberRow(row, row.upcRaw && row.upcRaw.trim() !== "" ? row.upcRaw : (row.skuRaw ?? null), normalizedKey, role));
      continue;
    }

    if (dupBlockers.length > 0) {
      const display = combined.kind === "matched" ? combined.product : undefined;
      results.push(
        dualBlockedRow(
          row,
          row.upcRaw,
          row.skuRaw ?? null,
          normalizedKey,
          "BLOCKED DUPLICATE VENDOR KEY",
          dupBlockers,
          display?.productCode ?? null,
          display ? currentValuesFromMiva(display) : {},
        ),
      );
      continue;
    }

    if (combined.kind === "matched") {
      results.push(buildDualMatchedRow(row, row.upcRaw, row.skuRaw ?? null, normalizedKey, combined.product, config, runDate, productCodeIndex));
      continue;
    }

    if (combined.kind === "mismatch") {
      results.push(
        dualBlockedRow(
          row,
          row.upcRaw,
          row.skuRaw ?? null,
          normalizedKey,
          "BLOCKED IDENTIFIER MISMATCH",
          ["IDENTIFIER_MISMATCH"],
          joinCodes([combined.a, combined.b]),
        ),
      );
      continue;
    }

    if (combined.kind === "ambiguous") {
      results.push(
        dualBlockedRow(row, row.upcRaw, row.skuRaw ?? null, normalizedKey, "BLOCKED AMBIGUOUS MIVA KEY", ["DUPLICATE_MIVA_GTIN"], joinCodes(combined.candidates)),
      );
      continue;
    }

    const blocker: BlockerCode = combined.kind === "excluded" ? "UNKNOWN_MIVA_BRAND" : "NO_MIVA_MATCH";
    const productCode = combined.kind === "excluded" ? joinCodes(combined.candidates) : null;
    const current = combined.kind === "excluded" && combined.candidates.length === 1 ? currentValuesFromMiva(combined.candidates[0]!) : {};
    results.push(
      dualBlockedRow(row, row.upcRaw, row.skuRaw ?? null, normalizedKey, "UNMATCHED - BRAND ELIGIBILITY UNKNOWN", [blocker], productCode, current),
    );
  }

  applySkuSiblingWarnings(results, vendorRows, skuRoles);

  // Pass 2: a Miva product only counts as missing if it was never touched
  // by any vendor row via EITHER identifier -- stricter than the
  // single-identifier path by necessity, since there are now two ways a
  // row could have referenced it.
  for (const row of mivaRows) {
    if (row.currentDsInvMgt.trim() === "") continue;
    if (!isBrandAllowed(row.brandRaw, config.brandAllowlist)) continue;
    const gtinValid = normalizeGtin(row.gtinRaw).valid;
    const mpnValid = normalizeSku(row.mpnRaw).valid;
    if (!gtinValid && !mpnValid) continue;
    if (usedProductCodes.has(row.productCode)) continue;

    const current = currentValuesFromMiva(row);
    const alreadyDiscontinued = (current.simpleInventory ?? "").trim() === "NO LONGER AVAILABLE";
    const gtinKey = normalizeGtin(row.gtinRaw).normalized;
    const mpnKey = normalizeSku(row.mpnRaw).normalized;

    if (isNativelyTrackedWithStock(row)) {
      results.push(trackedMissingRow(row, row.gtinRaw ?? row.mpnRaw, gtinKey ?? mpnKey ?? null, current));
      continue;
    }

    // Same rule as the single-identifier pass 2: missing live products are proposed NLA as
    // a row-by-row WARNING unless someone brought them back.
    const keys = [gtinKey, mpnKey].filter((k): k is string => k !== null);
    const broughtBack = keys.some((k) => options.broughtBackKeys?.has(k) ?? false);
    if (!alreadyDiscontinued && !broughtBack) {
      const vendorSaysDiscontinued =
        config.discontinuedThreshold !== undefined &&
        (options.discontinuedUpcs === undefined || keys.some((k) => options.discontinuedUpcs!.has(k)));
      results.push(missingProposedNlaRow(row, row.gtinRaw ?? row.mpnRaw, gtinKey ?? mpnKey ?? null, current, vendorSaysDiscontinued));
      continue;
    }

    results.push({
      sourceRowNumber: null,
      itemNo: null,
      rawUpc: row.gtinRaw ?? row.mpnRaw,
      normalizedUpc: (gtinKey ?? mpnKey) ?? null,
      description: null,
      productCode: row.productCode,
      matchOutcome: "MISSING - REVIEW REQUIRED",
      reviewClass: alreadyDiscontinued ? "UNCHANGED" : "BLOCKED",
      warningCodes: [],
      blockerCodes: alreadyDiscontinued ? [] : [config.missingBlockerCode ?? "MISSING_FROM_VENDOR"],
      totalQtyRaw: null,
      expectedDate: null,
      expectedDateSources: [],
      current,
      proposed: alreadyDiscontinued ? current : {},
      changed: false,
      isEligibleForApproval: false,
    });
  }

  return { rows: results };
}
