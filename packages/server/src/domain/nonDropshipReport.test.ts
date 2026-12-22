import { describe, it, expect } from "vitest";
import type { MivaRawRow } from "@cozywinters/shared";
import { XlsxDocument } from "../vendor/xlsxReader";
import { buildNonDropshipReport, buildNonDropshipSheets } from "./nonDropshipReport";

function row(over: Partial<MivaRawRow>): MivaRawRow {
  return {
    sourceRowNumber: 1,
    productCode: "X",
    productName: "Name",
    gtinRaw: "",
    mpnRaw: "",
    brandRaw: "",
    currentSimpleInventory: "",
    currentAvailability: "",
    currentRestockMessage: "",
    currentDataFeed: "",
    currentShoppingFeed: "",
    currentDsInvMgt: "",
    active: "true",
    ...over,
  };
}

const rows: MivaRawRow[] = [
  row({ productCode: "N-ACTIVE", productType: "Normal", brandRaw: "Acme", currentSimpleInventory: "Out of Stock", trackInventory: "0", price: "9.95" }),
  row({ productCode: "N-MANAGED", productType: "Normal", currentDsInvMgt: "1" }),
  row({ productCode: "N-OFF", productType: "Normal", active: "false", trackInventory: "1", currentStockLevel: "4" }),
  row({ productCode: "P1", productType: "Parent", brandRaw: "ParentBrand" }),
  row({ productCode: "P1-A", productType: "Variant", parentCode: "P1", active: "false", currentDsInvMgt: "1" }),
  row({ productCode: "P1-B", productType: "Variant", parentCode: "P1", active: "false", gtinRaw: "012345678905" }),
  row({ productCode: "P2", productType: "Parent", active: "false" }),
  row({ productCode: "P2-A", productType: "Variant", parentCode: "P2", active: "false" }),
  row({ productCode: "P3", productType: "Parent" }),
  row({ productCode: "P3-A", productType: "Variant", parentCode: "P3", active: "false", currentDsInvMgt: "NLA" }),
  row({ productCode: "LOST-A", productType: "Variant", parentCode: "GONE", active: "false" }),
];

describe("buildNonDropshipSheets", () => {
  const { active, inactive, counts } = buildNonDropshipSheets(rows, [{ vendorLabel: "Acme Co", brands: ["acme"] }]);
  const codes = (r: { rows: Record<string, string>[] }) => r.rows.map((x) => x["Product code"]);

  it("lists unmanaged active normals, and parents with their unmanaged variants, on the Active tab", () => {
    expect(codes(active)).toEqual(["N-ACTIVE", "P1", "P1-B"]);
  });

  it("puts inactive products, their variants and orphan variants on the Inactive tab", () => {
    expect(codes(inactive)).toEqual(["N-OFF", "P2", "P2-A", "LOST-A"]);
  });

  it("leaves out products the hub manages, including a parent whose only variant is managed", () => {
    expect(codes(active)).not.toContain("N-MANAGED");
    expect(codes(active)).not.toContain("P3");
    expect(counts.managedByHub).toBe(3);
    expect(counts).toMatchObject({ totalProducts: 11, activeRows: 3, inactiveRows: 4 });
  });

  it("fills the stock, vendor, price and active columns", () => {
    const n = active.rows[0]!;
    expect(n).toMatchObject({ Vendor: "Acme Co", "Built-in stock level": "N/A", "Simple inventory": "Out of Stock", Price: "9.95", Active: "Yes", Type: "Normal" });
    expect(inactive.rows[0]).toMatchObject({ "Built-in stock level": "4", Active: "No" });
    const variant = active.rows[2]!;
    expect(variant).toMatchObject({ Type: "Variant", "Parent code": "P1", Active: "Yes (via parent)", Brand: "ParentBrand", GTIN: "012345678905" });
    expect(inactive.rows[3]!.Active).toBe("Parent not found");
  });

  it("shades only parent rows", () => {
    expect(active.fills).toEqual([null, "EDEDED", null]);
  });
});

describe("buildNonDropshipReport", () => {
  it("builds a workbook with Active, Inactive and Notes tabs", async () => {
    const { xlsx } = await buildNonDropshipReport(rows, [], "test-pull");
    const doc = await XlsxDocument.load(xlsx);
    expect(doc.getSheetNames()).toEqual(["Active", "Inactive", "Notes"]);
    const active = await doc.getRows("Active");
    expect(active[0]![0]).toBe("Product code");
    expect(active).toHaveLength(4);
    const notes = await doc.getRows("Notes");
    expect(notes[1]![0]).toContain("test-pull");
  });
});
