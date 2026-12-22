import type { MivaRawRow } from "@cozywinters/shared";
import { sheetsToXlsx } from "../csv/writeXlsx";

/**
 * "Non-dropship products" report for Cale: every Miva product the hub does not manage (blank
 * Dropship Inventory Mgmt), with its current stock status, so it can be reviewed by eye. There is no
 * vendor file and nothing is compared; it is the state of the catalog as of one Miva pull.
 *
 * Two tabs, ACTIVE and INACTIVE, plus a Notes tab. Miva variants are always inactive themselves, so a
 * variant sits on the same tab as its parent. A parent is shown only when at least one of its variants
 * is not managed (or it has no variants and is not managed itself); only the unmanaged variants are
 * listed under it. A variant whose parent is missing from the pull goes on the Inactive tab.
 */

export const NON_DROPSHIP_HEADERS = [
  "Product code",
  "Product name",
  "Type",
  "Parent code",
  "Active",
  "Brand",
  "Vendor",
  "GTIN",
  "MPN",
  "Built-in stock level",
  "Simple inventory",
  "Availability",
  "Restock message",
  "Price",
  "Product page",
  "Change needed (for Cale or Justin)",
] as const;

export interface NonDropshipCounts {
  /** Rows in the pull. */
  totalProducts: number;
  /** Rows listed on the Active tab (parents, normals and their variants). */
  activeRows: number;
  /** Rows listed on the Inactive tab. */
  inactiveRows: number;
  /** Products left out because the hub manages them (Dropship Inventory Mgmt is set). */
  managedByHub: number;
}

export interface NonDropshipReport {
  xlsx: Buffer;
  counts: NonDropshipCounts;
}

export interface VendorBrandGroupLike {
  vendorLabel: string;
  brands: string[];
}

const PARENT_FILL = "EDEDED";
const isActive = (v: string | undefined) => ["true", "1", "yes"].includes((v ?? "").trim().toLowerCase());
const text = (v: string | null | undefined) => (v ?? "").trim();
const byCode = (a: MivaRawRow, b: MivaRawRow) => a.productCode.toLowerCase().localeCompare(b.productCode.toLowerCase());

type Kind = "parent" | "variant" | "normal";
function kindOf(r: MivaRawRow): Kind {
  const t = text(r.productType).toLowerCase();
  if (t === "parent") return "parent";
  if (t === "variant" || (t === "" && text(r.parentCode))) return "variant";
  return "normal";
}

/** Miva's own inventory tracking flag; the stock level only means something when it is on. */
function stockLevel(r: MivaRawRow): string {
  const tracking = text(r.trackInventory).toLowerCase();
  const on = tracking === "1" || tracking === "true" || tracking === "yes";
  return on ? text(r.currentStockLevel) : "N/A";
}

export function buildNonDropshipSheets(rows: MivaRawRow[], vendorGroups: VendorBrandGroupLike[]) {
  const vendorsByBrand = new Map<string, string[]>();
  for (const g of vendorGroups) {
    for (const brand of g.brands) {
      const key = brand.trim().toLowerCase();
      if (key) vendorsByBrand.set(key, [...(vendorsByBrand.get(key) ?? []), g.vendorLabel]);
    }
  }
  const vendorFor = (r: MivaRawRow) => (vendorsByBrand.get(text(r.brandRaw).toLowerCase()) ?? []).join(", ");

  const unique: MivaRawRow[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (!r.productCode || seen.has(r.productCode)) continue;
    seen.add(r.productCode);
    unique.push(r);
  }
  const unmanaged = (r: MivaRawRow) => text(r.currentDsInvMgt) === "";

  const parents = new Map<string, MivaRawRow>();
  const variantsOf = new Map<string, MivaRawRow[]>();
  for (const r of unique) {
    const k = kindOf(r);
    if (k === "parent") parents.set(r.productCode, r);
  }
  for (const r of unique) {
    if (kindOf(r) !== "variant") continue;
    const key = text(r.parentCode);
    variantsOf.set(key, [...(variantsOf.get(key) ?? []), r]);
  }
  const allVariantsOfParent = (code: string) => variantsOf.get(code) ?? [];

  type Listed = { row: MivaRawRow; kind: Kind; parentRow?: MivaRawRow; orphan?: boolean };
  const activeGroups: Listed[][] = [];
  const inactiveGroups: Listed[][] = [];
  let managedByHub = 0;

  const sortedNormalsAndParents = unique.filter((r) => kindOf(r) !== "variant").sort(byCode);
  for (const r of sortedNormalsAndParents) {
    const k = kindOf(r);
    const target = isActive(r.active) ? activeGroups : inactiveGroups;
    if (k === "normal") {
      if (unmanaged(r)) target.push([{ row: r, kind: k }]);
      else managedByHub++;
      continue;
    }
    // Parent
    const kids = allVariantsOfParent(r.productCode);
    if (kids.length === 0) {
      if (unmanaged(r)) target.push([{ row: r, kind: k }]);
      else managedByHub++;
      continue;
    }
    const listedKids = kids.filter(unmanaged).sort(byCode);
    managedByHub += kids.length - listedKids.length;
    if (listedKids.length > 0) {
      target.push([{ row: r, kind: k }, ...listedKids.map((v) => ({ row: v, kind: "variant" as Kind, parentRow: r }))]);
    }
  }
  // Variants whose parent is not in the pull
  const orphanKeys = [...variantsOf.keys()].filter((key) => !parents.has(key)).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  for (const key of orphanKeys) {
    const kids = variantsOf.get(key)!.filter(unmanaged).sort(byCode);
    managedByHub += variantsOf.get(key)!.length - kids.length;
    if (kids.length > 0) inactiveGroups.push(kids.map((v) => ({ row: v, kind: "variant" as Kind, orphan: true })));
  }

  const toRecord = (l: Listed): Record<string, string> => {
    const r = l.row;
    const activeText =
      l.kind === "variant" ? (l.orphan ? "Parent not found" : isActive(l.parentRow?.active) ? "Yes (via parent)" : "No (via parent)") : isActive(r.active) ? "Yes" : "No";
    return {
      "Product code": r.productCode,
      "Product name": text(r.productName),
      Type: l.kind === "parent" ? "Parent" : l.kind === "variant" ? "Variant" : "Normal",
      "Parent code": l.kind === "variant" ? text(r.parentCode) : "",
      Active: activeText,
      Brand: text(r.brandRaw) || text(l.parentRow?.brandRaw),
      Vendor: vendorFor(r) || (l.parentRow ? vendorFor(l.parentRow) : ""),
      GTIN: text(r.gtinRaw),
      MPN: text(r.mpnRaw),
      "Built-in stock level": stockLevel(r),
      "Simple inventory": text(r.currentSimpleInventory),
      Availability: text(r.currentAvailability),
      "Restock message": text(r.currentRestockMessage),
      Price: text(r.price),
      "Product page": text(r.productUrl),
      "Change needed (for Cale or Justin)": "",
    };
  };

  const flatten = (groups: Listed[][]) => {
    const flat = groups.flat();
    return {
      rows: flat.map(toRecord),
      fills: flat.map((l) => (l.kind === "parent" ? PARENT_FILL : null)),
    };
  };
  const active = flatten(activeGroups);
  const inactive = flatten(inactiveGroups);
  const counts: NonDropshipCounts = {
    totalProducts: unique.length,
    activeRows: active.rows.length,
    inactiveRows: inactive.rows.length,
    managedByHub,
  };
  return { active, inactive, counts };
}

export async function buildNonDropshipReport(rows: MivaRawRow[], vendorGroups: VendorBrandGroupLike[], snapshotLabel: string): Promise<NonDropshipReport> {
  const { active, inactive, counts } = buildNonDropshipSheets(rows, vendorGroups);
  const headers = [...NON_DROPSHIP_HEADERS];
  const notes = [
    `Non-dropship products, from the Miva catalog pull: ${snapshotLabel}.`,
    "These are the Miva products the hub does not manage (the Dropship Inventory Mgmt field is blank). Nothing here was compared against a vendor file; it is the current stock status as Miva has it.",
    `${counts.activeRows} rows on the Active tab, ${counts.inactiveRows} on the Inactive tab. ${counts.managedByHub} products are left out because the hub manages them.`,
    "Miva variants are never active themselves, so each variant is listed under its parent and follows the parent's Active status. Parent rows are shaded grey. A parent appears only when at least one of its variants is not managed by the hub.",
    "Built-in stock level shows N/A when Miva's own inventory tracking is turned off for that product; those products use Simple inventory (in stock or out of stock) instead.",
    "To flag a change, type it in the last column. Anything that needs to change in Miva can then be updated by Justin or sent back to be turned into an import file.",
  ].map((line) => ({ "About this report": line }));
  const xlsx = await sheetsToXlsx([
    { name: "Active", headers, rows: active.rows, rowFillColors: active.fills, sanitizeFormulas: true, numericColumns: ["Price"] },
    { name: "Inactive", headers, rows: inactive.rows, rowFillColors: inactive.fills, sanitizeFormulas: true, numericColumns: ["Price"] },
    { name: "Notes", headers: ["About this report"], rows: notes },
  ]);
  return { xlsx, counts };
}
