import { parse } from "csv-parse/sync";
import type { VendorRawRow } from "@cozywinters/shared";
import { interpretProductPhase } from "@cozywinters/shared";
import { ValidationError } from "../errors";
import { XlsxDocument } from "./xlsxReader";

/**
 * Column-name mapping for a UI-configured "simple CSV" vendor
 * (vendor_configs.file_shape = 'simple_csv'). Every value is the exact CSV
 * header text for that logical field -- this is deliberately the entire
 * configuration surface, so onboarding a vendor whose file is a single
 * header row with named columns needs no new code, only a Manage Vendors
 * form submission. Produced by ManageVendorsPage.tsx's "Simple CSV" form.
 */
export interface GenericCsvColumnMapping {
  identifierColumn: string;
  identifierType: "upc" | "sku";
  /** Only used when the vendor's matchStrategy is "upc-or-sku" -- the column holding the OTHER identifier (sku if identifierType is "upc", upc if identifierType is "sku"). Required by vendorConfigService's validation whenever that strategy is selected, otherwise must be absent. */
  secondaryIdentifierColumn?: string;
  descriptionColumn?: string;
  quantityColumn: string;
  /**
   * For vendors whose "quantity" column is a status word (e.g. "In Stock" /
   * "Out of Stock") instead of a number. Each in-stock value is converted to
   * the vendor's in-stock threshold and each out-of-stock value to 0, so the
   * normal reconcile rules apply unchanged. Matching is case-insensitive and
   * trimmed. A value in neither list (including blank) is passed through
   * as-is, so it is blocked as an invalid quantity rather than guessed at.
   */
  stockTextValues?: { inStock: string[]; outOfStock: string[] };
  /**
   * Optional column holding the vendor's own product status (e.g. "Active" /
   * "Discontinued"). Only matters when the vendor has a Discontinued threshold:
   * a row whose status is one of discontinuedStatusWords (or, with no words set,
   * any value reading as discontinued / end of life / EOL) is treated as
   * discontinued exactly like Gobi's Product Phase column. Every other value,
   * including blank, is treated as active.
   */
  statusColumn?: string;
  discontinuedStatusWords?: string[];
}

const normalizeWord = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * The product phase for a row's status cell: undefined when the vendor has no
 * status column (the row then carries no phase at all, as before), the cell
 * itself or "Discontinued (cell)" when it means discontinued, otherwise "".
 */
export function phaseFromStatus(raw: string | null, mapping: GenericCsvColumnMapping): string | undefined {
  if (!mapping.statusColumn) return undefined;
  const cell = (raw ?? "").trim();
  if (cell === "") return "";
  const words = (mapping.discontinuedStatusWords ?? []).filter((w) => w.trim() !== "");
  const readsDiscontinued = interpretProductPhase(cell) === "END_OF_LIFE_OR_DISCONTINUED";
  const matched = words.length > 0 ? words.some((w) => normalizeWord(w) === normalizeWord(cell)) : readsDiscontinued;
  if (!matched) return "";
  return readsDiscontinued ? cell : `Discontinued (${cell})`;
}

/** Adds productPhaseRaw only when the vendor has a status column, so rows for every other vendor are unchanged. */
function withPhase(row: VendorRawRow, statusRaw: string | null, mapping: GenericCsvColumnMapping): VendorRawRow {
  const phase = phaseFromStatus(statusRaw, mapping);
  return phase === undefined ? row : { ...row, productPhaseRaw: phase };
}

/** Translates a status-word cell to a synthetic quantity, or returns it unchanged when stockTextValues is off or the word is unrecognized. */
export function translateStockText(raw: string | null, mapping: GenericCsvColumnMapping, inStockQty: number): string | null {
  const values = mapping.stockTextValues;
  if (!values || raw === null) return raw;
  const key = raw.trim().toLowerCase();
  if (values.inStock.some((v) => v.trim().toLowerCase() === key)) return String(inStockQty);
  if (values.outOfStock.some((v) => v.trim().toLowerCase() === key)) return "0";
  return raw;
}

export interface ParsedGenericCsv {
  rows: VendorRawRow[];
}

/**
 * Parses a single-header-row CSV into VendorRawRow[] using a column_mapping
 * (see GenericCsvColumnMapping). Reuses csv-parse the same way
 * khParser.ts/fieldSheerParser.ts do; unlike those, this has no per-vendor
 * quirks (no BOM handling, no brand pre-filtering, no multi-row headers) --
 * that's exactly the class of vendor this path is meant for.
 */
export function parseGenericCsv(buffer: Buffer, mapping: GenericCsvColumnMapping, inStockQty = 1): ParsedGenericCsv {
  let records: Record<string, string>[];
  try {
    records = parse(buffer.toString("utf8"), {
      columns: true,
      skip_empty_lines: true,
      bom: true,
      relax_column_count: false,
    });
  } catch (err) {
    throw new ValidationError("FILE_UNREADABLE", "The uploaded file could not be read as a CSV.", err);
  }

  if (records.length === 0) {
    throw new ValidationError("ZERO_DATA_ROWS", "The file contains zero usable data rows.");
  }

  const headerRow = Object.keys(records[0]!);
  const requiredColumns = [mapping.identifierColumn, mapping.quantityColumn];
  if (mapping.descriptionColumn) requiredColumns.push(mapping.descriptionColumn);
  if (mapping.secondaryIdentifierColumn) requiredColumns.push(mapping.secondaryIdentifierColumn);
  if (mapping.statusColumn) requiredColumns.push(mapping.statusColumn);
  const missing = requiredColumns.filter((c) => !headerRow.includes(c));
  if (missing.length > 0) {
    throw new ValidationError(
      "REQUIRED_COLUMNS_MISSING",
      `The file is missing required columns: ${missing.join(", ")}.`,
      { missing },
    );
  }

  const rows: VendorRawRow[] = records.map((record, i) =>
    withPhase(
      {
        sourceRowNumber: i + 1,
        itemNoRaw: null,
        upcRaw: identifierValue(record, mapping, "upc"),
        skuRaw: identifierValue(record, mapping, "sku"),
        descriptionRaw: mapping.descriptionColumn ? (record[mapping.descriptionColumn] ?? null) : null,
        totalQtyRaw: translateStockText(record[mapping.quantityColumn] ?? null, mapping, inStockQty),
      },
      mapping.statusColumn ? (record[mapping.statusColumn] ?? null) : null,
      mapping,
    ),
  );

  return { rows };
}

/** Resolves one identifier type's value for a row: the primary column if its type matches, the secondary column if present and the OTHER type matches, otherwise null (this vendor's mapping doesn't carry that identifier type at all). */
function identifierValue(record: Record<string, string>, mapping: GenericCsvColumnMapping, type: "upc" | "sku"): string | null {
  if (mapping.identifierType === type) return record[mapping.identifierColumn] ?? null;
  if (mapping.secondaryIdentifierColumn) return record[mapping.secondaryIdentifierColumn] ?? null;
  return null;
}

/** Every real .xlsx (a zip archive) starts with the "PK" local-file-header signature -- cheap, reliable way to tell it apart from a text CSV before committing to either parser. */
function isXlsxSignature(buffer: Buffer): boolean {
  return buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}

/**
 * Same column_mapping shape as parseGenericCsv, but for a single-header-row
 * .xlsx export (first sheet only) instead of a CSV -- the UI-configured
 * "simple CSV" vendor shape now accepts either format, since both are just a
 * flat header row over named columns.
 */
async function parseGenericXlsx(buffer: Buffer, mapping: GenericCsvColumnMapping, inStockQty = 1): Promise<ParsedGenericCsv> {
  const doc = await XlsxDocument.load(buffer);
  const sheetName = doc.getSheetNames()[0];
  if (!sheetName) {
    throw new ValidationError("FILE_UNREADABLE", "The uploaded workbook contains no worksheets.");
  }

  const allRows = await doc.getRows(sheetName);
  const header = (allRows[0] ?? []).map((h) => (h ?? "").trim());

  const identifierIndex = header.indexOf(mapping.identifierColumn);
  const quantityIndex = header.indexOf(mapping.quantityColumn);
  const descriptionIndex = mapping.descriptionColumn ? header.indexOf(mapping.descriptionColumn) : -1;
  const secondaryIdentifierIndex = mapping.secondaryIdentifierColumn ? header.indexOf(mapping.secondaryIdentifierColumn) : -1;
  const statusIndex = mapping.statusColumn ? header.indexOf(mapping.statusColumn) : -1;

  const missing: string[] = [];
  if (identifierIndex < 0) missing.push(mapping.identifierColumn);
  if (quantityIndex < 0) missing.push(mapping.quantityColumn);
  if (mapping.descriptionColumn && descriptionIndex < 0) missing.push(mapping.descriptionColumn);
  if (mapping.secondaryIdentifierColumn && secondaryIdentifierIndex < 0) missing.push(mapping.secondaryIdentifierColumn);
  if (mapping.statusColumn && statusIndex < 0) missing.push(mapping.statusColumn);
  if (missing.length > 0) {
    throw new ValidationError(
      "REQUIRED_COLUMNS_MISSING",
      `The file is missing required columns: ${missing.join(", ")}.`,
      { missing },
    );
  }

  const rows: VendorRawRow[] = [];
  for (let rowNumber = 2; rowNumber <= allRows.length; rowNumber++) {
    const dataRow = allRows[rowNumber - 1] ?? [];
    const cellText = (index: number): string | null => (index >= 0 ? (dataRow[index] ?? null) : null);

    const identifierRaw = cellText(identifierIndex);
    const secondaryIdentifierRaw = cellText(secondaryIdentifierIndex);
    const descriptionRaw = cellText(descriptionIndex);
    const totalQtyRaw = translateStockText(cellText(quantityIndex), mapping, inStockQty);

    const isBlankRow = [identifierRaw, descriptionRaw, totalQtyRaw].every((v) => v === null || v.trim() === "");
    if (isBlankRow) continue;

    rows.push(
      withPhase(
        {
          sourceRowNumber: rowNumber - 1,
          itemNoRaw: null,
          upcRaw: mapping.identifierType === "upc" ? identifierRaw : secondaryIdentifierRaw,
          skuRaw: mapping.identifierType === "sku" ? identifierRaw : secondaryIdentifierRaw,
          descriptionRaw: mapping.descriptionColumn ? descriptionRaw : null,
          totalQtyRaw,
        },
        cellText(statusIndex),
        mapping,
      ),
    );
  }

  if (rows.length === 0) {
    throw new ValidationError("ZERO_DATA_ROWS", "The file contains zero usable data rows.");
  }

  return { rows };
}

/**
 * Entry point used by vendorFileRegistry for 'simple_csv'-shaped vendors:
 * dispatches to the CSV or .xlsx reader based on the file's own content
 * (never the filename), so a vendor configured once via the Manage Vendors
 * form accepts either format interchangeably.
 */
export function parseGenericVendorFile(
  buffer: Buffer,
  mapping: GenericCsvColumnMapping,
  inStockQty = 1,
): Promise<ParsedGenericCsv> | ParsedGenericCsv {
  return isXlsxSignature(buffer) ? parseGenericXlsx(buffer, mapping, inStockQty) : parseGenericCsv(buffer, mapping, inStockQty);
}
