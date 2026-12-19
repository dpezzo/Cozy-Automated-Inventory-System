import { describe, it, expect, vi } from "vitest";
import { parse } from "csv-parse/sync";
import type { MivaRawRow } from "@cozywinters/shared";
// vite cannot resolve the node:sqlite builtin by itself, so hand it the real module through Node's own loader.
vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});

import { buildFeedFromRows, FEED_HEADERS, tokenMatches } from "./shopperApprovedFeed";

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
    parentCode: "",
    productType: "Normal",
    productUrl: "https://example.com/x.html",
    thumbnailUrl: "https://example.com/x.jpg",
    ...over,
  };
}

const read = (csv: string) => parse(csv, { columns: true }) as Record<string, string>[];

describe("buildFeedFromRows", () => {
  const rows = [
    row({ productCode: "N1", productType: "Normal", brandRaw: "B", mpnRaw: "M1", gtinRaw: "111" }),
    row({ productCode: "N2", productType: "Normal", active: "false" }),
    row({ productCode: "P1", productType: "Parent", brandRaw: "B", mpnRaw: "MP" }),
    // a variant's own flag is ignored: it follows its active parent
    row({ productCode: "P1-A", productType: "Variant", parentCode: "P1", active: "false", gtinRaw: "222" }),
    row({ productCode: "P1-B", productType: "variant", parentCode: "P1", active: "false", gtinRaw: "333" }),
    row({ productCode: "P2", productType: "Parent", active: "false" }),
    row({ productCode: "P2-A", productType: "Variant", parentCode: "P2", active: "true" }),
    row({ productCode: "ORPHAN", productType: "Variant", parentCode: "GONE" }),
    row({ productCode: "N1", productType: "Normal" }),
  ];
  const { csv, counts } = buildFeedFromRows(rows);
  const out = read(csv);

  it("uses Shopper Approved's column names", () => {
    expect(Object.keys(out[0]!)).toEqual([...FEED_HEADERS]);
  });

  it("includes active normals and parents, and variants of active parents only", () => {
    expect(out.map((r) => r.id)).toEqual(["N1", "P1", "P1-A", "P1-B"]);
    expect(counts).toMatchObject({ rows: 4, normals: 1, parents: 1, variants: 2, variantsSkipped: 2 });
  });

  it("gives variants their parent's code as the group and nothing else does", () => {
    expect(out.find((r) => r.id === "P1-A")!.item_group_id).toBe("P1");
    expect(out.find((r) => r.id === "P1")!.item_group_id).toBe("");
    expect(out.find((r) => r.id === "N1")!.item_group_id).toBe("");
  });

  it("counts rows lacking both a GTIN and a brand plus MPN, without inventing values", () => {
    expect(counts.missingIdentifiers).toBe(0);
    const bare = buildFeedFromRows([row({ productCode: "Z" })]);
    expect(bare.counts.missingIdentifiers).toBe(1);
    expect(read(bare.csv)[0]!["brand/manufacturer"]).toBe("");
  });
});

describe("tokenMatches", () => {
  it("accepts only the exact token", () => {
    expect(tokenMatches("abc", "abc")).toBe(true);
    expect(tokenMatches("abd", "abc")).toBe(false);
    expect(tokenMatches("abcd", "abc")).toBe(false);
    expect(tokenMatches("abc", null)).toBe(false);
    expect(tokenMatches("", "")).toBe(false);
  });
});
