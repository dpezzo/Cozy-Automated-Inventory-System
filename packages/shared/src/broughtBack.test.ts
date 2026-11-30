import { describe, it, expect } from "vitest";
import { reconcile } from "./reconcile";
import { interpretProductPhase, BROUGHT_BACK_PHASE } from "./productPhase";
import { VENDOR_REGISTRY } from "./vendorRegistry";
import type { MivaRawRow, VendorRawRow, VendorRuleConfig } from "./types";

// "Bring back" on the Discontinued List page: one mechanism for both kinds of discontinued
// signal -- a vendor's own phase column (Gobi) and a separate discontinued list (Olliix).

const RUN_DATE = { year: 2026, month: 11, day: 29 };
const GOBI: VendorRuleConfig = { ...VENDOR_REGISTRY.gobi, brandAllowlist: [...VENDOR_REGISTRY.gobi.brandAllowlist] };
const OLLIIX: VendorRuleConfig = { ...VENDOR_REGISTRY.olliix, brandAllowlist: [...VENDOR_REGISTRY.olliix.brandAllowlist], discontinuedThreshold: 10 };

const gobiRow = (sku: string, qty: string, phase: string | null): VendorRawRow => ({
  sourceRowNumber: 2, itemNoRaw: sku, upcRaw: null, skuRaw: sku, descriptionRaw: "Jacket", totalQtyRaw: qty, productPhaseRaw: phase,
});
const mivaGobi = (mpn: string, code: string): MivaRawRow => ({
  sourceRowNumber: 1, productCode: code, productName: "Jacket", gtinRaw: null, mpnRaw: mpn, brandRaw: "Gobi Heat",
  currentSimpleInventory: "IN STOCK", currentAvailability: "in stock", currentRestockMessage: "", currentDataFeed: "Yes", currentShoppingFeed: "", currentDsInvMgt: "1",
});
const olliixRow = (upc: string, qty: string): VendorRawRow => ({ sourceRowNumber: 3, itemNoRaw: upc, upcRaw: upc, descriptionRaw: "Throw", totalQtyRaw: qty });
const mivaOlliix = (gtin: string, code: string): MivaRawRow => ({
  sourceRowNumber: 2, productCode: code, productName: "Throw", gtinRaw: gtin, mpnRaw: null, brandRaw: "Beautyrest",
  currentSimpleInventory: "IN STOCK", currentAvailability: "in stock", currentRestockMessage: "", currentDataFeed: "Yes", currentShoppingFeed: "", currentDsInvMgt: "1",
});

describe("brought back", () => {
  it("reads as Active, never as an unrecognized phase", () => {
    expect(interpretProductPhase(BROUGHT_BACK_PHASE)).toBe("ACTIVE");
  });

  it("overrides Gobi's own End of Life phase: low stock is SOLD OUT instead of NLA, and Run Review shows why", () => {
    const run = (keys?: Set<string>) =>
      reconcile([gobiRow("JKT-S", "3", "End of Life (EOL)")], [mivaGobi("JKT-S", "jkt-s")], { config: GOBI, runDate: RUN_DATE, broughtBackKeys: keys }).rows[0]!;
    expect(run().proposed.simpleInventory).toBe("NO LONGER AVAILABLE");
    const back = run(new Set(["JKT-S"]));
    expect(back.proposed.simpleInventory).toBe("SOLD OUT");
    expect(back.productPhase).toBe(BROUGHT_BACK_PHASE);
    expect(back.warningCodes).not.toContain("UNRECOGNIZED_PRODUCT_PHASE");
  });

  it("a brought-back Gobi product missing from the file keeps the ordinary block instead of an NLA proposal", () => {
    const run = (keys?: Set<string>) =>
      reconcile([gobiRow("OTHER", "50", "Active")], [mivaGobi("OTHER", "other"), mivaGobi("GONE-S", "gone-s")], { config: GOBI, runDate: RUN_DATE, broughtBackKeys: keys }).rows.find(
        (r) => r.productCode === "gone-s",
      )!;
    expect(run().warningCodes).toContain("MISSING_FROM_VENDOR_PROPOSED_NLA");
    const back = run(new Set(["GONE-S"]));
    expect(back.reviewClass).toBe("BLOCKED");
    expect(back.warningCodes).not.toContain("MISSING_FROM_VENDOR_PROPOSED_NLA");
  });

  it("also overrides the Olliix discontinued list when both name the same UPC", () => {
    const listed = new Set(["675716465209"]);
    const row = reconcile([olliixRow("675716465209", "3")], [mivaOlliix("675716465209", "p1")], {
      config: OLLIIX, runDate: RUN_DATE, discontinuedUpcs: listed, broughtBackKeys: new Set(["675716465209"]),
    }).rows[0]!;
    expect(row.proposed.simpleInventory).toBe("SOLD OUT");
    expect(row.productPhase).toBe(BROUGHT_BACK_PHASE);
  });

  it("does nothing for a vendor without a discontinued threshold", () => {
    const noThreshold: VendorRuleConfig = { ...GOBI, discontinuedThreshold: undefined };
    const row = reconcile([gobiRow("JKT-S", "3", "Active")], [mivaGobi("JKT-S", "jkt-s")], { config: noThreshold, runDate: RUN_DATE, broughtBackKeys: new Set(["JKT-S"]) }).rows[0]!;
    expect(row.productPhase).toBe("Active");
  });
});
