import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { parseGenericCsv, parseGenericVendorFile } from "./genericCsvParser";

const CSV = ["UPC,Description,Qty", "012345678905,Widget,10", "012345678912,Gadget,0"].join("\n");

/** Builds a minimal single-sheet .xlsx buffer (inline strings, no sharedStrings.xml) for exercising the xlsx path of a "simple_csv" vendor without a fixture file on disk. */
async function buildMinimalXlsx(rows: string[][]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0"?><workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  const cellXml = (rowIdx: number, values: string[]) =>
    `<row r="${rowIdx + 1}">${values
      .map((v, colIdx) => {
        const col = String.fromCharCode(65 + colIdx);
        return `<c r="${col}${rowIdx + 1}" t="inlineStr"><is><t>${v}</t></is></c>`;
      })
      .join("")}</row>`;
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0"?><worksheet><sheetData>${rows.map((r, i) => cellXml(i, r)).join("")}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("parseGenericCsv", () => {
  it("parses rows using the given column mapping (upc identifier)", () => {
    const { rows } = parseGenericCsv(Buffer.from(CSV, "utf8"), {
      identifierColumn: "UPC",
      identifierType: "upc",
      descriptionColumn: "Description",
      quantityColumn: "Qty",
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      sourceRowNumber: 1,
      upcRaw: "012345678905",
      skuRaw: null,
      descriptionRaw: "Widget",
      totalQtyRaw: "10",
    });
    expect(rows[1]).toMatchObject({ upcRaw: "012345678912", totalQtyRaw: "0" });
  });

  it("reads the identifier as skuRaw when identifierType is 'sku'", () => {
    const skuCsv = ["SKU,Qty", "ABC-1,5"].join("\n");
    const { rows } = parseGenericCsv(Buffer.from(skuCsv, "utf8"), {
      identifierColumn: "SKU",
      identifierType: "sku",
      quantityColumn: "Qty",
    });
    expect(rows[0]).toMatchObject({ skuRaw: "ABC-1", upcRaw: null });
  });

  it("throws REQUIRED_COLUMNS_MISSING when a mapped column is absent", () => {
    expect(() =>
      parseGenericCsv(Buffer.from(CSV, "utf8"), {
        identifierColumn: "NotAColumn",
        identifierType: "upc",
        quantityColumn: "Qty",
      }),
    ).toThrowError(/missing required columns/i);
  });

  it("throws ZERO_DATA_ROWS on a header-only file", () => {
    expect(() =>
      parseGenericCsv(Buffer.from("UPC,Qty\n", "utf8"), {
        identifierColumn: "UPC",
        identifierType: "upc",
        quantityColumn: "Qty",
      }),
    ).toThrowError(/zero usable data rows/i);
  });

  it("populates both upcRaw and skuRaw when a secondaryIdentifierColumn is configured", () => {
    const bothCsv = ["UPC,SKU,Qty", "012345678905,ABC-1,10"].join("\n");
    const { rows } = parseGenericCsv(Buffer.from(bothCsv, "utf8"), {
      identifierColumn: "UPC",
      identifierType: "upc",
      secondaryIdentifierColumn: "SKU",
      quantityColumn: "Qty",
    });
    expect(rows[0]).toMatchObject({ upcRaw: "012345678905", skuRaw: "ABC-1" });
  });

  it("throws REQUIRED_COLUMNS_MISSING when the secondaryIdentifierColumn is absent", () => {
    expect(() =>
      parseGenericCsv(Buffer.from(CSV, "utf8"), {
        identifierColumn: "UPC",
        identifierType: "upc",
        secondaryIdentifierColumn: "SKU",
        quantityColumn: "Qty",
      }),
    ).toThrowError(/missing required columns/i);
  });
});

describe("parseGenericVendorFile", () => {
  it("parses a CSV buffer the same as parseGenericCsv", async () => {
    const result = await parseGenericVendorFile(Buffer.from(CSV, "utf8"), {
      identifierColumn: "UPC",
      identifierType: "upc",
      descriptionColumn: "Description",
      quantityColumn: "Qty",
    });
    expect(result.rows).toHaveLength(2);
  });

  it("parses an .xlsx buffer using the same column mapping", async () => {
    const xlsx = await buildMinimalXlsx([
      ["UPC", "Description", "Qty"],
      ["012345678905", "Widget", "10"],
      ["012345678912", "Gadget", "0"],
    ]);
    const result = await parseGenericVendorFile(xlsx, {
      identifierColumn: "UPC",
      identifierType: "upc",
      descriptionColumn: "Description",
      quantityColumn: "Qty",
    });
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ upcRaw: "012345678905", descriptionRaw: "Widget", totalQtyRaw: "10" });
    expect(result.rows[1]).toMatchObject({ upcRaw: "012345678912", totalQtyRaw: "0" });
  });

  it("throws REQUIRED_COLUMNS_MISSING for an .xlsx missing a mapped column", async () => {
    const xlsx = await buildMinimalXlsx([
      ["SKU", "Qty"],
      ["ABC-1", "5"],
    ]);
    await expect(
      parseGenericVendorFile(xlsx, { identifierColumn: "UPC", identifierType: "upc", quantityColumn: "Qty" }),
    ).rejects.toThrowError(/missing required columns/i);
  });
});

describe("stockTextValues (status-word quantity column)", () => {
  const mapping = {
    identifierColumn: "UPC",
    identifierType: "upc" as const,
    secondaryIdentifierColumn: "SKU",
    descriptionColumn: "Product Name",
    quantityColumn: "Stock Status",
    stockTextValues: { inStock: ["In Stock"], outOfStock: ["Out of Stock"] },
  };
  const csv = [
    "SKU,UPC,Product Name,Stock Status",
    "A1,,Thing,In Stock",
    '"12v-Ext 24""",810783023697,"Cable (24"")",  out of stock ',
    "C3,,Other,Backordered",
    "D4,,Blank,",
  ].join("\n");

  it("maps in stock to the threshold, out of stock to 0, and leaves unknown words for the blocker", () => {
    const { rows } = parseGenericCsv(Buffer.from(csv), mapping, 6);
    expect(rows.map((r) => r.totalQtyRaw)).toEqual(["6", "0", "Backordered", ""]);
    expect(rows[1]!.skuRaw).toBe('12v-Ext 24"');
    expect(rows[1]!.upcRaw).toBe("810783023697");
  });

  it("leaves numeric quantities untouched when stockTextValues is not set", () => {
    const { rows } = parseGenericCsv(Buffer.from(CSV), { identifierColumn: "UPC", identifierType: "upc", quantityColumn: "Qty" }, 6);
    expect(rows.map((r) => r.totalQtyRaw)).toEqual(["10", "0"]);
  });
});

describe("statusColumn (vendor's own discontinued status)", () => {
  const base = { identifierColumn: "UPC", identifierType: "upc" as const, quantityColumn: "Qty" };
  const csv = ["UPC,Qty,Status", "111,5,Active", "222,3,Discontinued", "333,2,  closeout ", "444,1,End of Life", "555,9,"].join("\n");

  it("with no words set, anything reading as discontinued / end of life is discontinued; everything else is active", () => {
    const { rows } = parseGenericCsv(Buffer.from(csv), { ...base, statusColumn: "Status" });
    expect(rows.map((r) => r.productPhaseRaw)).toEqual(["", "Discontinued", "", "End of Life", ""]);
  });

  it("with words set, only those words count (case and spaces ignored), labeled so the engine reads them as discontinued", () => {
    const { rows } = parseGenericCsv(Buffer.from(csv), { ...base, statusColumn: "Status", discontinuedStatusWords: ["Closeout", "discontinued"] });
    expect(rows.map((r) => r.productPhaseRaw)).toEqual(["", "Discontinued", "Discontinued (closeout)", "", ""]);
  });

  it("a vendor without a status column gets no phase at all, and a missing status column is reported", () => {
    expect(parseGenericCsv(Buffer.from(csv), base).rows[0]).not.toHaveProperty("productPhaseRaw");
    expect(() => parseGenericCsv(Buffer.from(csv), { ...base, statusColumn: "Lifecycle" })).toThrow(/Lifecycle/);
  });
});
