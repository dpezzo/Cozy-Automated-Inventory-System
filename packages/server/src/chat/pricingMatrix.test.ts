import { describe, it, expect } from "vitest";
import { buildPricingMatrix, shouldIncludePricingMatrix } from "./pricingMatrix";
import { editableContentSchema } from "./content";

const content = editableContentSchema.parse({
  dataSheet: [],
  competitor: [],
  products: [{ code: "pro6", name: "PRO 6-Pair", category: "PRO Series", price: 1949, summary: "Six pairs." }],
  faqs: [],
  pricingMatrix: {
    note: "Published prices change.",
    rows: [
      { brandProduct: "Alpine Dryers PRO", capacity: "6 pair", productCode: "pro6" },
      { brandProduct: "Williams W6", capacity: "6 pair", listedPrice: "$1,849" },
      { brandProduct: "Gone product", capacity: "9 pair", productCode: "missing" },
      { brandProduct: "No price", capacity: "3 pair" },
    ],
  },
});

describe("pricing table", () => {
  it("asks for the table only when the shopper wants a price table or comparison", () => {
    expect(shouldIncludePricingMatrix("can you show a price comparison table?")).toBe(true);
    expect(shouldIncludePricingMatrix("compare prices please")).toBe(true);
    expect(shouldIncludePricingMatrix("what is the price of the PRO 6")).toBe(false);
    expect(shouldIncludePricingMatrix("show me a table of boot sizes")).toBe(false);
    expect(shouldIncludePricingMatrix("Compare the PRO, Black Diamond, Zephyr and Fire & Rescue lines in a table.")).toBe(true);
    expect(shouldIncludePricingMatrix("compare the PRO and Black Diamond")).toBe(false);
  });

  it("takes Alpine prices from the product list and drops rows it cannot back up", () => {
    const matrix = buildPricingMatrix(content)!;
    expect(matrix.note).toBe("Published prices change.");
    expect(matrix.rows).toEqual([
      { brandProduct: "Alpine Dryers PRO", capacity: "6 pair", listedPrice: "$1,949", productPath: "/product/pro6" },
      { brandProduct: "Williams W6", capacity: "6 pair", listedPrice: "$1,849" },
    ]);
  });

  it("gives no table when the content has none", () => {
    expect(buildPricingMatrix({ ...content, pricingMatrix: undefined })).toBeUndefined();
  });
});
