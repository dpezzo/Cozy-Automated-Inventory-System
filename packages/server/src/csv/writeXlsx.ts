import JSZip from "jszip";
import { sanitizeForSpreadsheetViewing } from "./writeCsv";

// A minimal, dependency-light .xlsx writer -- mirrors xlsxReader.ts's choice
// to build directly on jszip rather than pull in a full spreadsheet library.
// Strings go through a shared-strings table (the form Excel itself writes, and
// the one Excel is happiest with for table header cells). The data is written
// as a real Excel Table (banded rows, filter buttons on the header, sortable)
// with a frozen header row and sized columns, so a report opens ready to use
// instead of as a bare grid.

function columnLetter(zeroBasedIndex: number): string {
  let n = zeroBasedIndex + 1;
  let letters = "";
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Excel rejects characters that are illegal in XML 1.0; strip them rather than produce a file Excel has to "repair". */
function stripIllegalXmlChars(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
}

export interface WriteXlsxOptions {
  sanitizeFormulas?: boolean;
  sheetName?: string;
  /** Headers whose plain-number values should be stored as real numbers (right-aligned, summable) rather than text. Leave identifier columns (UPC, SKU) out: numbers would drop leading zeros. */
  numericColumns?: string[];
  /** Excel table style. Medium 2 = blue header with light-blue banded rows. */
  tableStyle?: string;
  /** Optional background color per data row (same order as the rows), as 6-digit RGB hex like "C6EFCE"; null/undefined leaves the row unfilled. */
  rowFillColors?: (string | null | undefined)[];
}

const PLAIN_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;
const MAX_COLUMN_WIDTH = 60;
const MIN_COLUMN_WIDTH = 10;
/** Rows sampled to size a column; a full scan of a very large report isn't needed to pick a sensible width. */
const WIDTH_SAMPLE_ROWS = 500;

/** A valid Excel table name: starts with a letter or underscore, letters/digits/underscores only. */
function tableNameFor(sheetName: string): string {
  const cleaned = sheetName.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `T_${cleaned}`;
}

/** Table column names must be unique and non-blank (Excel compares them case-insensitively). */
function uniqueColumnNames(headers: string[]): string[] {
  const seen = new Set<string>();
  return headers.map((h, i) => {
    let name = h.trim() === "" ? `Column${i + 1}` : h;
    while (seen.has(name.toLowerCase())) name = `${name}_${i + 1}`;
    seen.add(name.toLowerCase());
    return name;
  });
}

export interface XlsxSheet<T extends object = Record<string, unknown>> extends WriteXlsxOptions {
  /** Tab name: at most 31 characters, none of []:*?/\ , and unique within the workbook. */
  name: string;
  headers: string[];
  rows: T[];
}

const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML_HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;

/** One workbook with one tab per sheet. Strings and row fills are shared across the tabs; each tab is its own Excel table. */
export async function sheetsToXlsx(sheets: XlsxSheet<any>[]): Promise<Buffer> {
  if (sheets.length === 0) throw new Error("sheetsToXlsx needs at least one sheet.");
  const sharedStrings: string[] = [];
  const sharedIndex = new Map<string, number>();
  let stringReferenceCount = 0;
  const stringCell = (ref: string, value: string): string => {
    let idx = sharedIndex.get(value);
    if (idx === undefined) {
      idx = sharedStrings.length;
      sharedStrings.push(value);
      sharedIndex.set(value, idx);
    }
    stringReferenceCount++;
    return `<c r="${ref}" t="s"><v>${idx}</v></c>`;
  };

  // Row fills: style index 0 is the default; each distinct color gets its own fill + cell format.
  const fillColors: string[] = [];
  const styleFor = (color: string | null | undefined): number => {
    if (!color || !/^[0-9A-Fa-f]{6}$/.test(color)) return 0;
    const upper = color.toUpperCase();
    let at = fillColors.indexOf(upper);
    if (at < 0) {
      fillColors.push(upper);
      at = fillColors.length - 1;
    }
    return at + 1;
  };
  const styleAttr = (style: number): string => (style > 0 ? ` s="${style}"` : "");

  const built = sheets.map((sheet, sheetIndex) => {
    const headers = sheet.headers;
    const sanitize = sheet.sanitizeFormulas ?? false;
    const numericColumns = new Set(sheet.numericColumns ?? []);
    const tableStyle = sheet.tableStyle ?? "TableStyleMedium2";
    const columnNames = uniqueColumnNames(headers);
    const dataRows = sheet.rows.map((row) =>
      headers.map((h) => {
        const raw = (row as Record<string, unknown>)[h];
        const text = raw === null || raw === undefined ? "" : stripIllegalXmlChars(String(raw));
        return sanitize ? sanitizeForSpreadsheetViewing(text) : text;
      }),
    );
    const rowStyles = dataRows.map((_, r) => styleFor(sheet.rowFillColors?.[r]));

    const headerCells = columnNames.map((name, i) => stringCell(`${columnLetter(i)}1`, name)).join("");
    const bodyRowsXml = dataRows
      .map((values, r) => {
        const rowNumber = r + 2;
        const style = rowStyles[r]!;
        const cells = values
          .map((v, i) => {
            const ref = `${columnLetter(i)}${rowNumber}`;
            if (v === "") return style > 0 ? `<c r="${ref}"${styleAttr(style)}/>` : "";
            if (numericColumns.has(headers[i]!) && PLAIN_NUMBER.test(v)) return `<c r="${ref}"${styleAttr(style)}><v>${v}</v></c>`;
            return stringCell(ref, v).replace(`<c r="${ref}" t="s">`, `<c r="${ref}"${styleAttr(style)} t="s">`);
          })
          .join("");
        return `<row r="${rowNumber}">${cells}</row>`;
      })
      .join("");
    const sheetDataXml = `<sheetData><row r="1">${headerCells}</row>${bodyRowsXml}</sheetData>`;

    const widths = headers.map((h, i) => {
      let longest = h.length + 4; // room for the filter button
      for (const values of dataRows.slice(0, WIDTH_SAMPLE_ROWS)) longest = Math.max(longest, values[i]!.length + 2);
      return Math.min(Math.max(longest, MIN_COLUMN_WIDTH), MAX_COLUMN_WIDTH);
    });
    const colsXml = `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`;
    const viewsXml = `<sheetViews><sheetView workbookViewId="0"${sheetIndex === 0 ? ' tabSelected="1"' : ""}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`;

    // A table needs a header plus at least one data row to be valid; with zero rows the sheet is just the header.
    const hasTable = headers.length > 0 && dataRows.length > 0;
    const lastRef = `${columnLetter(headers.length - 1)}${dataRows.length + 1}`;
    const tableName = tableNameFor(sheet.name);
    const tablePartsXml = hasTable ? `<tableParts count="1"><tablePart r:id="rId1"/></tableParts>` : "";
    const sheetXml = `${XML_HEAD}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">${viewsXml}${colsXml}${sheetDataXml}${tablePartsXml}</worksheet>`;
    const tableXml = `${XML_HEAD}<table xmlns="${NS_MAIN}" id="${sheetIndex + 1}" name="${xmlEscape(tableName)}" displayName="${xmlEscape(tableName)}" ref="A1:${lastRef}" totalsRowShown="0"><autoFilter ref="A1:${lastRef}"/><tableColumns count="${columnNames.length}">${columnNames
      .map((n, i) => `<tableColumn id="${i + 1}" name="${xmlEscape(n)}"/>`)
      .join("")}</tableColumns><tableStyleInfo name="${xmlEscape(tableStyle)}" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`;
    const sheetRelsXml = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS_REL}/table" Target="../tables/table${sheetIndex + 1}.xml"/></Relationships>`;
    return { sheetXml, tableXml, sheetRelsXml, hasTable, name: sheet.name };
  });

  const sharedStringsXml = `${XML_HEAD}<sst xmlns="${NS_MAIN}" count="${stringReferenceCount}" uniqueCount="${sharedStrings.length}">${sharedStrings
    .map((s) => `<si><t xml:space="preserve">${xmlEscape(s)}</t></si>`)
    .join("")}</sst>`;

  const sharedId = `rId${sheets.length + 1}`;
  const stylesId = `rId${sheets.length + 2}`;
  const workbookXml = `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>${built
    .map((b, i) => `<sheet name="${xmlEscape(b.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("")}</sheets></workbook>`;
  const hasStyles = fillColors.length > 0;
  const workbookRelsXml = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${built
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join("")}<Relationship Id="${sharedId}" Type="${NS_REL}/sharedStrings" Target="sharedStrings.xml"/>${
    hasStyles ? `<Relationship Id="${stylesId}" Type="${NS_REL}/styles" Target="styles.xml"/>` : ""
  }</Relationships>`;
  const rootRelsXml = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const contentTypesXml = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${built
    .map(
      (b, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>${
          b.hasTable ? `<Override PartName="/xl/tables/table${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>` : ""
        }`,
    )
    .join("")}<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>${
    hasStyles ? `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` : ""
  }</Types>`;
  const stylesXml = `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="${fillColors.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fillColors
    .map((c) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/><bgColor indexed="64"/></patternFill></fill>`)
    .join("")}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${fillColors.length + 1}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${fillColors
    .map((_, i) => `<xf numFmtId="0" fontId="0" fillId="${i + 2}" borderId="0" xfId="0" applyFill="1"/>`)
    .join("")}</cellXfs></styleSheet>`;

  const zip = new JSZip();
  zip.file("[Content_Types].xml", contentTypesXml);
  if (hasStyles) zip.file("xl/styles.xml", stylesXml);
  zip.file("_rels/.rels", rootRelsXml);
  zip.file("xl/workbook.xml", workbookXml);
  zip.file("xl/_rels/workbook.xml.rels", workbookRelsXml);
  zip.file("xl/sharedStrings.xml", sharedStringsXml);
  built.forEach((b, i) => {
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, b.sheetXml);
    if (b.hasTable) {
      zip.file(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, b.sheetRelsXml);
      zip.file(`xl/tables/table${i + 1}.xml`, b.tableXml);
    }
  });
  return zip.generateAsync({ type: "nodebuffer" });
}

export async function rowsToXlsx<T extends object>(rows: T[], headers: string[], options: WriteXlsxOptions = {}): Promise<Buffer> {
  return sheetsToXlsx([{ ...options, name: options.sheetName ?? "Sheet1", headers, rows }]);
}
