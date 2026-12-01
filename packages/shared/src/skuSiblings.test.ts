import { describe, it, expect } from "vitest";
import { reconcile } from "./reconcile";
import { VENDOR_REGISTRY } from "./vendorRegistry";
import type { MivaRawRow, VendorRawRow, VendorRuleConfig } from "./types";

// Same UPC, different SKU: Olliix replaced BR54-0664 with BR54-0664N and lists both.
const OLLIIX = VENDOR_REGISTRY.olliix;
const RUN_DATE = { year: 2026, month: 12, day: 1 };
const UPC = "675716123456";
const STRATEGIES: VendorRuleConfig["matchStrategy"][] = ["upc-or-sku", "sku-to-mpn", "upc-to-gtin"];

function vendorRow(sku: string, qty: string, n: number, upc = UPC): VendorRawRow {
  return { sourceRowNumber: n, itemNoRaw: sku, upcRaw: upc, skuRaw: sku, descriptionRaw: `Throw ${sku}`, totalQtyRaw: qty };
}

function miva(code: string, mpn: string | null, gtin: string | null = UPC, overrides: Partial<MivaRawRow> = {}): MivaRawRow {
  return {
    sourceRowNumber: 1,
    productCode: code,
    productName: code,
    gtinRaw: gtin,
    mpnRaw: mpn,
    brandRaw: OLLIIX.brandAllowlist[0] ?? "Olliix",
    currentSimpleInventory: "IN STOCK",
    currentAvailability: "in stock",
    currentRestockMessage: "",
    currentDataFeed: "Yes",
    currentShoppingFeed: "",
    currentDsInvMgt: "1",
    ...overrides,
  };
}

const FILE = [vendorRow("BR54-0664", "0", 2), vendorRow("BR54-0664N", "791", 3)];
const run = (file: VendorRawRow[], mivaRows: MivaRawRow[], matchStrategy: VendorRuleConfig["matchStrategy"]) =>
  reconcile(file, mivaRows, { config: { ...OLLIIX, matchStrategy }, runDate: RUN_DATE }).rows;

describe.each(STRATEGIES)("same UPC, different SKU (%s)", (strategy) => {
  it("Miva still has the OLD SKU: the old row matches as a WARNING showing the stocked sibling", () => {
    const rows = run(FILE, [miva("throw-0664", "BR54-0664")], strategy);
    const old = rows.find((r) => r.itemNo === "BR54-0664")!;
    expect(old.matchOutcome).toBe("MATCHED");
    expect(old.productCode).toBe("throw-0664");
    expect(old.reviewClass).toBe("WARNING");
    expect(old.warningCodes).toContain("VENDOR_SKU_REPLACED");
    expect(old.proposed.simpleInventory).toBe("SOLD OUT");
    expect(old.skuSiblings).toEqual({ upc: UPC, rowSku: "BR54-0664", mivaMpn: "BR54-0664", siblings: [{ sku: "BR54-0664N", totalQtyRaw: "791" }] });

    const sibling = rows.find((r) => r.itemNo === "BR54-0664N")!;
    expect(sibling.matchOutcome).toBe("SAME UPC - OTHER SKU MATCHED");
    expect(sibling.reviewClass).toBe("UNCHANGED");
    expect(sibling.isEligibleForApproval).toBe(false);
    expect(sibling.productCode).toBe("throw-0664");
    expect(rows.some((r) => r.reviewClass === "BLOCKED")).toBe(false);
    expect(rows.filter((r) => r.matchOutcome === "MISSING - REVIEW REQUIRED")).toHaveLength(0);
  });

  it("Miva already has the NEW SKU: still warns every time, even when nothing changes", () => {
    const rows = run(FILE, [miva("throw-0664", "BR54-0664N")], strategy);
    const current = rows.find((r) => r.itemNo === "BR54-0664N")!;
    expect(current.matchOutcome).toBe("MATCHED");
    expect(current.changed).toBe(false);
    expect(current.reviewClass).toBe("WARNING");
    expect(current.warningCodes).toEqual(["VENDOR_SKU_REPLACED"]);
    expect(rows.find((r) => r.itemNo === "BR54-0664")!.matchOutcome).toBe("SAME UPC - OTHER SKU MATCHED");
  });

  it("Miva's MPN matches neither SKU: the UPC finds the product and the stocked row is proposed as a warning", () => {
    const rows = run(FILE, [miva("throw-0664", "OLD-MPN", UPC, { currentSimpleInventory: "SOLD OUT", currentAvailability: "out of stock" })], strategy);
    const stocked = rows.find((r) => r.itemNo === "BR54-0664N")!;
    expect(stocked.matchOutcome).toBe("MATCHED");
    expect(stocked.productCode).toBe("throw-0664");
    expect(stocked.reviewClass).toBe("WARNING");
    expect(stocked.warningCodes).toContain("VENDOR_SKU_REPLACED_MPN_UNMATCHED");
    expect(stocked.proposed.simpleInventory).toBe("IN STOCK");
    expect(stocked.skuSiblings?.mivaMpn).toBe("OLD-MPN");
    expect(rows.find((r) => r.itemNo === "BR54-0664")!.matchOutcome).toBe("SAME UPC - OTHER SKU MATCHED");
    expect(rows.filter((r) => r.matchOutcome === "MISSING - REVIEW REQUIRED")).toHaveLength(0);
  });

  it("the same UPC AND the same SKU twice is still a blocked duplicate", () => {
    const rows = run([vendorRow("BR54-0664", "0", 2), vendorRow("BR54-0664", "5", 3)], [miva("throw-0664", "BR54-0664")], strategy);
    expect(rows.filter((r) => r.itemNo === "BR54-0664").every((r) => r.reviewClass === "BLOCKED")).toBe(true);
  });
});

describe("same UPC, different SKU: edge cases", () => {
  it("a sibling row blocked for its own reason (bad quantity) stays blocked but still carries the sibling details", () => {
    const rows = run([vendorRow("BR54-0664", "abc", 2), vendorRow("BR54-0664N", "791", 3)], [miva("throw-0664", "BR54-0664")], "upc-or-sku");
    const old = rows.find((r) => r.itemNo === "BR54-0664")!;
    expect(old.reviewClass).toBe("BLOCKED");
    expect(old.warningCodes).not.toContain("VENDOR_SKU_REPLACED");
    expect(old.skuSiblings?.siblings[0]?.sku).toBe("BR54-0664N");
  });

  it("a UPC on no Miva product by MPN or GTIN keeps the ordinary handling", () => {
    const rows = run(FILE, [miva("other", "ZZZ", "000000000000")], "upc-or-sku");
    expect(rows.filter((r) => r.sourceRowNumber !== null).every((r) => r.blockerCodes.includes("DUPLICATE_VENDOR_UPC"))).toBe(true);
  });

  it("unrelated rows are untouched (no sibling details, no new warning)", () => {
    const rows = run([...FILE, vendorRow("SOLO-1", "40", 4, "675716999999")], [miva("throw-0664", "BR54-0664"), miva("solo", "SOLO-1", "675716999999")], "upc-or-sku");
    const solo = rows.find((r) => r.itemNo === "SOLO-1")!;
    expect(solo.skuSiblings).toBeUndefined();
    expect(solo.warningCodes).toEqual([]);
  });
});

describe("Miva MPN updates export", () => {
  it("lists one line per matched product with every SKU sharing its UPC", async () => {
    const { toMivaMpnUpdateRows } = await import("./reports");
    const rows = run([...FILE, vendorRow("SOLO-1", "40", 4, "675716999999")], [miva("throw-0664", "BR54-0664"), miva("solo", "SOLO-1", "675716999999")], "upc-or-sku");
    expect(toMivaMpnUpdateRows(rows)).toEqual([
      {
        PRODUCT_CODE: "throw-0664",
        UPC,
        MIVA_MPN: "BR54-0664",
        MATCHED_VENDOR_SKU: "BR54-0664",
        MATCHED_SKU_QTY: "0",
        OTHER_SKUS_SAME_UPC: "BR54-0664N (qty 791)",
        WARNING: "VENDOR_SKU_REPLACED",
        CURRENT_STATUS: "IN STOCK",
        PROPOSED_STATUS: "SOLD OUT",
      },
    ]);
  });
});
