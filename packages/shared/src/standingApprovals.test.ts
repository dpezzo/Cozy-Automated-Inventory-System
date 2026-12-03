import { describe, it, expect } from "vitest";
import { reconcile } from "./reconcile";
import { attachStandingApprovalTargets, isStandingApprovalEligible } from "./standingApprovals";
import { VENDOR_REGISTRY } from "./vendorRegistry";
import type { MivaRawRow, VendorRawRow } from "./types";

const OLLIIX = VENDOR_REGISTRY.olliix;
const UPC = "675716123456";
const row = (sku: string, qty: string, n: number): VendorRawRow => ({ sourceRowNumber: n, itemNoRaw: sku, upcRaw: UPC, skuRaw: sku, descriptionRaw: sku, totalQtyRaw: qty });
const miva = (mpn: string, overrides: Partial<MivaRawRow> = {}): MivaRawRow => ({
  sourceRowNumber: 1,
  productCode: "throw-0664",
  productName: "throw",
  gtinRaw: UPC,
  mpnRaw: mpn,
  brandRaw: OLLIIX.brandAllowlist[0] ?? "Olliix",
  currentSimpleInventory: "IN STOCK",
  currentAvailability: "in stock",
  currentRestockMessage: "",
  currentDataFeed: "Yes",
  currentShoppingFeed: "",
  currentDsInvMgt: "1",
  ...overrides,
});

function targets(file: VendorRawRow[], m: MivaRawRow[]) {
  const rows = reconcile(file, m, { config: { ...OLLIIX, matchStrategy: "upc-or-sku" }, runDate: { year: 2026, month: 12, day: 2 } }).rows;
  return attachStandingApprovalTargets(rows, m, "olliix");
}

describe("standing approval targets: replaced SKU", () => {
  const base = [row("BR54-0664", "0", 2), row("BR54-0664N", "791", 3)];

  it("the matched row gets a target; the reference-only sibling row does not", () => {
    const rows = targets(base, [miva("BR54-0664N")]);
    const matched = rows.find((r) => r.itemNo === "BR54-0664N")!;
    expect(matched.standingApproval).toMatchObject({ vendorKey: "olliix", scope: "VENDOR_SKU_REPLACED", groupKey: `${UPC}|throw-0664` });
    expect(isStandingApprovalEligible(matched)).toBe(true);
    expect(rows.find((r) => r.itemNo === "BR54-0664")!.standingApproval).toBeNull();
  });

  it("the fingerprint ignores quantities but changes with the SKUs listed or Miva's MPN", () => {
    const fp = (file: VendorRawRow[], m: MivaRawRow[]) => targets(file, m).find((r) => r.matchOutcome === "MATCHED")!.standingApproval!.fingerprint;
    const original = fp(base, [miva("BR54-0664N")]);
    expect(fp([row("BR54-0664", "0", 2), row("BR54-0664N", "12", 3)], [miva("BR54-0664N")])).toBe(original);
    expect(fp([...base, row("BR54-0664X", "5", 4)], [miva("BR54-0664N")])).not.toBe(original);
    expect(fp(base, [miva("BR54-0664")])).not.toBe(original);
  });

  it("a second, unrelated warning makes the row ineligible", () => {
    const rows = targets(base, [miva("BR54-0664N", { currentSimpleInventory: "NO LONGER AVAILABLE" })]);
    const matched = rows.find((r) => r.itemNo === "BR54-0664N")!;
    expect(matched.warningCodes).toContain("MIVA_MARKED_DISCONTINUED");
    expect(matched.standingApproval).toBeNull();
    expect(isStandingApprovalEligible(matched)).toBe(false);
  });
});
