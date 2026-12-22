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
    row({
      productCode: "N1",
      productName: " Normal One ",
      productType: "Normal",
      thumbnailUrl: "https://example.com/n1.jpg",
      productUrl: "https://example.com/n1.html",
      brandRaw: " Acme ",
      mpnRaw: "MPN-1",
      gtinRaw: "012345678905",
    }),
    row({ productCode: "N2", productType: "Normal", active: "false" }),
    row({ productCode: "P1", productType: "Parent", thumbnailUrl: "https://example.com/p1.jpg" }),
    // variants never appear, even when their parent is active
    row({ productCode: "P1-A", productType: "Variant", parentCode: "P1", active: "true" }),
    row({ productCode: "P1-B", productType: "variant", parentCode: "P1", active: "false" }),
    row({ productCode: "P2", productType: "Parent", active: "false" }),
    row({ productCode: "P2-A", productType: "Variant", parentCode: "P2", active: "true" }),
    row({ productCode: "ORPHAN", productType: "Variant", parentCode: "GONE" }),
    row({ productCode: "N3", productType: "Normal", thumbnailUrl: "", productUrl: "" }),
    row({ productCode: "N1", productType: "Normal" }),
  ];
  const { csv, counts } = buildFeedFromRows(rows);
  const out = read(csv);

  it("has the required Shopper Approved columns", () => {
    expect([...FEED_HEADERS]).toEqual(["id", "title", "brand", "link", "image_link", "mpn", "gtin"]);
    expect(Object.keys(out[0]!)).toEqual([...FEED_HEADERS]);
  });

  it("includes active normals and parents only, once each, with no variants", () => {
    expect(out.map((r) => r.id)).toEqual(["N1", "P1", "N3"]);
    expect(counts).toEqual({ rows: 3, normals: 2, parents: 1, missingImage: 1, missingUrl: 1, missingIdentifier: 2 });
  });

  it("writes the trimmed name, brand, page link, image link, MPN and GTIN", () => {
    expect(out[0]).toEqual({
      id: "N1",
      title: "Normal One",
      brand: "Acme",
      link: "https://example.com/n1.html",
      image_link: "https://example.com/n1.jpg",
      mpn: "MPN-1",
      gtin: "012345678905",
    });
    expect(out.find((r) => r.id === "N3")!.image_link).toBe("");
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
