import { describe, it, expect } from "vitest";
import { reconcile, trackedStockEmptyProducts } from "./reconcile";
import { VENDOR_REGISTRY } from "./vendorRegistry";
import type { MivaRawRow, VendorRawRow } from "./types";

const OLLIIX_RULE_CONFIG = VENDOR_REGISTRY.olliix;
const RUN_DATE = { year: 2026, month: 9, day: 18 };

function emptyOlliixRow(overrides: Partial<VendorRawRow>): VendorRawRow {
  return {
    sourceRowNumber: 3,
    itemNoRaw: "ITEM-1",
    upcRaw: "000000000001",
    descriptionRaw: "Test item",
    totalQtyRaw: "10",
    warehouses: {
      WDC: { invQtyRaw: "10", incomingDateRaw: null, incomingQtyRaw: "0" },
      SD3: { invQtyRaw: "0", incomingDateRaw: null, incomingQtyRaw: "0" },
      SD2: { invQtyRaw: "0", incomingDateRaw: null, incomingQtyRaw: "0" },
    },
    ...overrides,
  };
}

function mivaRow(overrides: Partial<MivaRawRow>): MivaRawRow {
  return {
    sourceRowNumber: 1,
    productCode: "P999",
    productName: "Missing Product",
    gtinRaw: "000000000999",
    mpnRaw: "MPN-999",
    brandRaw: "Serta",
    currentSimpleInventory: "IN STOCK",
    currentAvailability: "in stock",
    currentRestockMessage: "",
    currentDataFeed: "Yes",
    currentShoppingFeed: "",
    currentDsInvMgt: "1",
    ...overrides,
  };
}

describe("reconcile: Miva products missing from Olliix", () => {
  it("proposes NLA for a missing live product as a WARNING (row-by-row approval) when it is not already discontinued", () => {
    const { rows } = reconcile([], [mivaRow({ currentSimpleInventory: "IN STOCK" })], {
      config: OLLIIX_RULE_CONFIG,
      runDate: RUN_DATE,
      discontinuedUpcs: new Set(),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MISSING - REVIEW REQUIRED");
    expect(rows[0]!.reviewClass).toBe("WARNING");
    expect(rows[0]!.warningCodes).toEqual(["MISSING_FROM_VENDOR_UNCONFIRMED_NLA"]);
    expect(rows[0]!.blockerCodes).toEqual([]);
    expect(rows[0]!.proposed.simpleInventory).toBe("NO LONGER AVAILABLE");
    expect(rows[0]!.isEligibleForApproval).toBe(true);
  });

  it("treats an already-discontinued missing product as UNCHANGED, not a review-required exception", () => {
    const { rows } = reconcile([], [mivaRow({ currentSimpleInventory: "NO LONGER AVAILABLE" })], {
      config: OLLIIX_RULE_CONFIG,
      runDate: RUN_DATE,
    });
    expect(rows).toHaveLength(1);
    // Still identifies why the row exists...
    expect(rows[0]!.matchOutcome).toBe("MISSING - REVIEW REQUIRED");
    // ...but is no longer a blocking exception, since Miva already reflects
    // the discontinued state and nothing new is being asserted.
    expect(rows[0]!.reviewClass).toBe("UNCHANGED");
    expect(rows[0]!.blockerCodes).toEqual([]);
    expect(rows[0]!.proposed).toEqual(rows[0]!.current);
    expect(rows[0]!.isEligibleForApproval).toBe(false);
  });

  it("does not treat a missing product as discontinued merely because it is currently SOLD OUT", () => {
    const { rows } = reconcile([], [mivaRow({ currentSimpleInventory: "SOLD OUT" })], {
      config: OLLIIX_RULE_CONFIG,
      runDate: RUN_DATE,
    });
    // SOLD OUT is still live: proposed NLA for review, not skipped as already discontinued.
    expect(rows[0]!.reviewClass).toBe("WARNING");
    expect(rows[0]!.proposed.simpleInventory).toBe("NO LONGER AVAILABLE");
  });

  it("still matches the same product when it reappears in Olliix, but flags it for review since Miva already shows it discontinued", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({ currentSimpleInventory: "NO LONGER AVAILABLE" })];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.proposed.simpleInventory).toBe("IN STOCK");
    expect(rows[0]!.changed).toBe(true);
    // Was CLEAN (silently reactivatable) before MIVA_MARKED_DISCONTINUED
    // was added -- a product already shown discontinued in Miva must never
    // be bulk-approvable without a human looking at it first.
    expect(rows[0]!.reviewClass).toBe("WARNING");
    expect(rows[0]!.warningCodes).toContain("MIVA_MARKED_DISCONTINUED");
  });
});

describe("reconcile: parent-inactive warning", () => {
  it("flags a matched variant with MIVA_PARENT_INACTIVE when its parent product is inactive", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [
      mivaRow({ parentCode: "PARENT1" }),
      mivaRow({
        sourceRowNumber: 2,
        productCode: "PARENT1",
        gtinRaw: "",
        mpnRaw: "",
        currentDsInvMgt: "",
        active: "false",
      }),
    ];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.warningCodes).toContain("MIVA_PARENT_INACTIVE");
  });

  it("does not flag a matched variant whose parent is active", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [
      mivaRow({ parentCode: "PARENT1" }),
      mivaRow({
        sourceRowNumber: 2,
        productCode: "PARENT1",
        gtinRaw: "",
        mpnRaw: "",
        currentDsInvMgt: "",
        active: "true",
      }),
    ];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.warningCodes).not.toContain("MIVA_PARENT_INACTIVE");
  });

  it("does not flag a matched product with no parentCode (not a variant)", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({})];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.warningCodes).not.toContain("MIVA_PARENT_INACTIVE");
  });
});

describe("reconcile: DS_INV_MGT tracked-flag warnings", () => {
  it("forces a genuine match against a blank-DS_INV_MGT Miva row to WARNING with MIVA_NOT_DROPSHIP_TRACKED", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({ currentDsInvMgt: "" })];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.changed).toBe(true);
    expect(rows[0]!.reviewClass).toBe("WARNING");
    expect(rows[0]!.warningCodes).toContain("MIVA_NOT_DROPSHIP_TRACKED");
  });

  it("forces a genuine match against an NLA-flagged Miva row to WARNING with MIVA_CURRENTLY_NLA", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({ currentDsInvMgt: "NLA" })];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.changed).toBe(true);
    expect(rows[0]!.reviewClass).toBe("WARNING");
    expect(rows[0]!.warningCodes).toContain("MIVA_CURRENTLY_NLA");
  });

  it("still resolves CLEAN for a normal tracked (DS_INV_MGT=1) match with no other warning", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({ currentSimpleInventory: "SOLD OUT", currentDsInvMgt: "1" })];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reviewClass).toBe("CLEAN");
    expect(rows[0]!.warningCodes).toEqual([]);
  });

  it("never synthesizes a MISSING row for a blank-DS_INV_MGT, brand-eligible Miva product with no vendor match", () => {
    const { rows } = reconcile([], [mivaRow({ currentDsInvMgt: "" })], {
      config: OLLIIX_RULE_CONFIG,
      runDate: RUN_DATE,
    });
    expect(rows).toHaveLength(0);
  });

  it("forces a genuine match to WARNING with MIVA_MARKED_DISCONTINUED when status already says NO LONGER AVAILABLE, even though DS_INV_MGT is properly tracked (\"1\")", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({ currentSimpleInventory: "NO LONGER AVAILABLE", currentDsInvMgt: "1" })];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.changed).toBe(true);
    expect(rows[0]!.reviewClass).toBe("WARNING");
    expect(rows[0]!.warningCodes).toEqual(["MIVA_MARKED_DISCONTINUED"]);
  });
});

describe("reconcile: Miva built-in inventory tracking blocker", () => {
  it("blocks a genuine match when Miva's native tracking is on and there is stock", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({ trackInventory: "1", currentStockLevel: "2" })];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.reviewClass).toBe("BLOCKED");
    expect(rows[0]!.blockerCodes).toEqual(["MIVA_BUILT_IN_INVENTORY_TRACKED"]);
    expect(rows[0]!.proposed).toEqual({});
    expect(rows[0]!.isEligibleForApproval).toBe(false);
  });

  it("does not block when native tracking is on but the stock count is blank", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({ trackInventory: "1", currentStockLevel: "" })];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.blockerCodes).not.toContain("MIVA_BUILT_IN_INVENTORY_TRACKED");
  });

  for (const stock of ["0", "-1"]) {
    it(`hands a tracked product with stock ${stock} back to the vendor file and flags it`, () => {
      const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
      const miva = [mivaRow({ currentSimpleInventory: "SOLD OUT", trackInventory: "1", currentStockLevel: stock })];
      const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
      expect(rows[0]!.proposed.simpleInventory).toBe("IN STOCK");
      expect(rows[0]!.reviewClass).toBe("WARNING");
      expect(rows[0]!.warningCodes).toEqual(["MIVA_TRACKED_STOCK_EMPTY"]);
      expect(rows[0]!.isEligibleForApproval).toBe(true);
      expect(trackedStockEmptyProducts(rows)).toEqual(["P999"]);
    });
  }

  it("flags a used-up tracked product that is also missing from the file", () => {
    const miva = [mivaRow({ trackInventory: "1", currentStockLevel: "0" })];
    const { rows } = reconcile([], miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows[0]!.warningCodes).toEqual(["MISSING_FROM_VENDOR_UNCONFIRMED_NLA", "MIVA_TRACKED_STOCK_EMPTY"]);
  });

  it("does not block when native tracking is on but the stock count is negative", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({ trackInventory: "1", currentStockLevel: "-1" })];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.blockerCodes).not.toContain("MIVA_BUILT_IN_INVENTORY_TRACKED");
  });

  it("does not block when native tracking is off, regardless of stock count", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({ trackInventory: "0", currentStockLevel: "5" })];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.blockerCodes).not.toContain("MIVA_BUILT_IN_INVENTORY_TRACKED");
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
  });

  it("does not block when tracking/stock fields are entirely absent (today's default)", () => {
    const olliix = [emptyOlliixRow({ upcRaw: "000000000999", totalQtyRaw: "10" })];
    const miva = [mivaRow({})];
    const { rows } = reconcile(olliix, miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.blockerCodes).not.toContain("MIVA_BUILT_IN_INVENTORY_TRACKED");
  });
});

describe("reconcile: Miva-tracked products missing from the vendor file", () => {
  for (const matchStrategy of ["upc-to-gtin", "sku-to-mpn", "upc-or-sku"] as const) {
    it(`never proposes NLA for one (${matchStrategy})`, () => {
      const config = { ...OLLIIX_RULE_CONFIG, matchStrategy };
      const miva = [mivaRow({ trackInventory: "1", currentStockLevel: "6" })];
      const { rows } = reconcile([], miva, { config, runDate: RUN_DATE, discontinuedUpcs: new Set(["000000000999"]) });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.matchOutcome).toBe("MISSING - REVIEW REQUIRED");
      expect(rows[0]!.reviewClass).toBe("BLOCKED");
      expect(rows[0]!.blockerCodes).toEqual(["MIVA_BUILT_IN_INVENTORY_TRACKED"]);
      expect(rows[0]!.warningCodes).toEqual([]);
      expect(rows[0]!.proposed).toEqual({});
      expect(rows[0]!.isEligibleForApproval).toBe(false);
    });
  }

  it("still proposes NLA when tracking is off", () => {
    const miva = [mivaRow({ trackInventory: "0", currentStockLevel: "6" })];
    const { rows } = reconcile([], miva, { config: OLLIIX_RULE_CONFIG, runDate: RUN_DATE });
    expect(rows[0]!.proposed.simpleInventory).toBe("NO LONGER AVAILABLE");
  });
});

describe("reconcile: matchStrategy upc-or-sku", () => {
  const DUAL_CONFIG = { ...OLLIIX_RULE_CONFIG, matchStrategy: "upc-or-sku" as const };

  function dualVendorRow(overrides: Partial<VendorRawRow>): VendorRawRow {
    return {
      sourceRowNumber: 3,
      itemNoRaw: "ITEM-1",
      upcRaw: null,
      skuRaw: null,
      descriptionRaw: "Test item",
      totalQtyRaw: "10",
      ...overrides,
    };
  }

  it("shows the SKU in the UPC / SKU column when the file's UPC cell is empty", () => {
    const vendor = [dualVendorRow({ upcRaw: "", skuRaw: "NOPE-1" })];
    const { rows } = reconcile(vendor, [mivaRow({})], { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows[0]!.rawUpc).toBe("NOPE-1");
  });

  it("matches normally when UPC and SKU agree on the same product", () => {
    const vendor = [dualVendorRow({ upcRaw: "000000000999", skuRaw: "MPN-999" })];
    const miva = [mivaRow({})];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.productCode).toBe("P999");
  });

  it("forces WARNING with MIVA_MARKED_DISCONTINUED for a genuine dual-identifier match whose status already says NO LONGER AVAILABLE", () => {
    const vendor = [dualVendorRow({ upcRaw: "000000000999", skuRaw: "MPN-999" })];
    const miva = [mivaRow({ currentSimpleInventory: "NO LONGER AVAILABLE", currentDsInvMgt: "1" })];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reviewClass).toBe("WARNING");
    expect(rows[0]!.warningCodes).toEqual(["MIVA_MARKED_DISCONTINUED"]);
  });

  it("blocks a dual-identifier match when Miva's native tracking is on and stock is zero or greater", () => {
    const vendor = [dualVendorRow({ upcRaw: "000000000999", skuRaw: "MPN-999" })];
    const miva = [mivaRow({ trackInventory: "1", currentStockLevel: "3" })];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.reviewClass).toBe("BLOCKED");
    expect(rows[0]!.blockerCodes).toEqual(["MIVA_BUILT_IN_INVENTORY_TRACKED"]);
    expect(rows[0]!.isEligibleForApproval).toBe(false);
  });

  it("blocks with IDENTIFIER_MISMATCH when UPC and SKU each cleanly resolve to different products", () => {
    const vendor = [dualVendorRow({ upcRaw: "000000000999", skuRaw: "MPN-888" })];
    const miva = [mivaRow({ productCode: "P999", gtinRaw: "000000000999", mpnRaw: "MPN-999" }), mivaRow({ productCode: "P888", gtinRaw: "000000000888", mpnRaw: "MPN-888" })];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("BLOCKED IDENTIFIER MISMATCH");
    expect(rows[0]!.reviewClass).toBe("BLOCKED");
    expect(rows[0]!.blockerCodes).toEqual(["IDENTIFIER_MISMATCH"]);
    expect(rows[0]!.productCode).toBe("P888|P999");
  });

  it("falls back to the UPC match when the SKU is blank", () => {
    const vendor = [dualVendorRow({ upcRaw: "000000000999", skuRaw: null })];
    const miva = [mivaRow({})];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.productCode).toBe("P999");
  });

  it("falls back to the SKU match when the UPC is blank", () => {
    const vendor = [dualVendorRow({ upcRaw: null, skuRaw: "MPN-999" })];
    const miva = [mivaRow({})];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.productCode).toBe("P999");
  });

  it("uses a uniquely-resolving SKU to disambiguate a UPC duplicated across two Miva products", () => {
    const vendor = [dualVendorRow({ upcRaw: "000000000999", skuRaw: "MPN-A" })];
    const miva = [
      mivaRow({ productCode: "PA", gtinRaw: "000000000999", mpnRaw: "MPN-A" }),
      mivaRow({ productCode: "PB", gtinRaw: "000000000999", mpnRaw: "MPN-B" }),
    ];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MATCHED");
    expect(rows[0]!.productCode).toBe("PA");
  });

  it("stays blocked ambiguous when neither identifier can narrow a duplicated UPC down to one product", () => {
    const vendor = [dualVendorRow({ upcRaw: "000000000999", skuRaw: null })];
    const miva = [
      mivaRow({ productCode: "PA", gtinRaw: "000000000999", mpnRaw: "MPN-A" }),
      mivaRow({ productCode: "PB", gtinRaw: "000000000999", mpnRaw: "MPN-B" }),
    ];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("BLOCKED AMBIGUOUS MIVA KEY");
  });

  it("blocks a row whose SKU is duplicated in the vendor file even though its UPC is unique", () => {
    const vendor = [
      dualVendorRow({ sourceRowNumber: 3, upcRaw: "000000000999", skuRaw: "MPN-SHARED" }),
      dualVendorRow({ sourceRowNumber: 4, upcRaw: "000000000888", skuRaw: "MPN-SHARED" }),
    ];
    const miva = [mivaRow({ productCode: "P999", gtinRaw: "000000000999", mpnRaw: "MPN-999" })];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.matchOutcome).toBe("BLOCKED DUPLICATE VENDOR KEY");
      expect(row.blockerCodes).toEqual(["DUPLICATE_VENDOR_SKU"]);
    }
  });

  it("only treats a Miva product as missing when neither its GTIN nor its MPN appears in the vendor file", () => {
    // Vendor file references this product via SKU/MPN only -- its GTIN is
    // never mentioned. Must NOT be treated as missing.
    const vendor = [dualVendorRow({ upcRaw: null, skuRaw: "MPN-999" })];
    const miva = [mivaRow({})];
    const { rows } = reconcile(vendor, miva, { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows.filter((r) => r.matchOutcome === "MISSING - REVIEW REQUIRED")).toHaveLength(0);
  });

  it("flags a Miva product as missing when absent from the vendor file via both identifiers", () => {
    const { rows } = reconcile([], [mivaRow({})], { config: DUAL_CONFIG, runDate: RUN_DATE });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchOutcome).toBe("MISSING - REVIEW REQUIRED");
    expect(rows[0]!.reviewClass).toBe("WARNING");
    expect(rows[0]!.warningCodes).toEqual(["MISSING_FROM_VENDOR_UNCONFIRMED_NLA"]);
    expect(rows[0]!.proposed.simpleInventory).toBe("NO LONGER AVAILABLE");
  });

  it("applies the Discontinued threshold on the Both path: a listed product below it is NLA, at/above it follows stock", () => {
    const config = { ...DUAL_CONFIG, discontinuedThreshold: 10 };
    const listed = new Set(["000000000999"]);
    const low = reconcile([dualVendorRow({ upcRaw: "000000000999", skuRaw: "MPN-999", totalQtyRaw: "1" })], [mivaRow({ currentSimpleInventory: "SOLD OUT" })], {
      config,
      runDate: RUN_DATE,
      discontinuedUpcs: listed,
    }).rows.find((r) => r.matchOutcome === "MATCHED")!;
    expect(low.productPhase).toBe("Discontinued (vendor list)");
    expect(low.proposed.simpleInventory).toBe("NO LONGER AVAILABLE");
    expect(low.changed).toBe(true);

    const high = reconcile([dualVendorRow({ upcRaw: "000000000999", skuRaw: "MPN-999", totalQtyRaw: "40" })], [mivaRow({})], {
      config,
      runDate: RUN_DATE,
      discontinuedUpcs: listed,
    }).rows.find((r) => r.matchOutcome === "MATCHED")!;
    expect(high.proposed.simpleInventory).toBe("IN STOCK");

    const revived = reconcile([dualVendorRow({ upcRaw: "000000000999", skuRaw: "MPN-999", totalQtyRaw: "1" })], [mivaRow({})], {
      config,
      runDate: RUN_DATE,
      discontinuedUpcs: listed,
      broughtBackKeys: new Set(["000000000999"]),
    }).rows.find((r) => r.matchOutcome === "MATCHED")!;
    expect(revived.proposed.simpleInventory).toBe("SOLD OUT");
  });

  it("keeps the hard block for a missing product someone brought back (matched on either identifier)", () => {
    const { rows } = reconcile([], [mivaRow({})], { config: DUAL_CONFIG, runDate: RUN_DATE, broughtBackKeys: new Set(["MPN-999"]) });
    expect(rows[0]!.reviewClass).toBe("BLOCKED");
  });
});
