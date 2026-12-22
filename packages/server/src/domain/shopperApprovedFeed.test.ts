import { describe, it, expect, vi } from "vitest";
import { parse } from "csv-parse/sync";
import type { MivaRawRow } from "@cozywinters/shared";
// vite cannot resolve the node:sqlite builtin by itself, so hand it the real module through Node's own loader.
vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});

import { buildFeedFromRows, FEED_HEADERS, plainText, tokenMatches } from "./shopperApprovedFeed";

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
      feedDescription: " A fine product. ",
    }),
    row({ productCode: "N2", productType: "Normal", active: "false" }),
    // P1 has active variants, so it is a group ID only, never a row
    row({ productCode: "P1", productType: "Parent", brandRaw: "ParentBrand", feedDescription: "Parent text." }),
    // Miva variants are always inactive themselves; they are judged by their parent
    row({ productCode: "P1-A", productType: "Variant", parentCode: "P1", active: "false", mpnRaw: "MPN-A", thumbnailUrl: "https://example.com/a.jpg" }),
    row({ productCode: "P1-B", productType: "variant", parentCode: "P1", active: "false", currentSimpleInventory: "NO LONGER AVAILABLE" }),
    // P2 is inactive: it and its variants are left out
    row({ productCode: "P2", productType: "Parent", active: "false" }),
    row({ productCode: "P2-A", productType: "Variant", parentCode: "P2", active: "false" }),
    row({ productCode: "ORPHAN", productType: "Variant", parentCode: "GONE" }),
    // P3's only variant is discontinued, so P3 is listed itself
    row({ productCode: "P3", productType: "Parent" }),
    row({ productCode: "P3-A", productType: "Variant", parentCode: "P3", active: "false", currentSimpleInventory: "NO LONGER AVAILABLE" }),
    row({ productCode: "N3", productType: "Normal", thumbnailUrl: "", productUrl: "" }),
    row({ productCode: "N1", productType: "Normal" }),
  ];
  const { csv, counts } = buildFeedFromRows(rows);
  const out = read(csv);

  it("has the Shopper Approved columns", () => {
    expect([...FEED_HEADERS]).toEqual(["id", "title", "description", "brand", "link", "image_link", "mpn", "item_group_id", "gtin"]);
    expect(Object.keys(out[0]!)).toEqual([...FEED_HEADERS]);
  });

  it("lists active normals, variants of active parents that are still available, and parents with no such variants", () => {
    expect(out.map((r) => r.id)).toEqual(["N1", "P1-A", "P3", "N3"]);
    expect(counts).toEqual({
      rows: 4, normals: 2, variants: 1, parents: 1,
      missingImage: 1, missingUrl: 1, missingIdentifier: 2, missingDescription: 2,
    });
  });

  it("writes a normal product's fields", () => {
    expect(out[0]).toEqual({
      id: "N1",
      title: "Normal One",
      description: "A fine product.",
      brand: "Acme",
      link: "https://example.com/n1.html",
      image_link: "https://example.com/n1.jpg",
      mpn: "MPN-1",
      item_group_id: "",
      gtin: "012345678905",
    });
  });

  it("groups a variant under its parent and borrows the parent's brand and description", () => {
    const v = out.find((r) => r.id === "P1-A")!;
    expect(v.item_group_id).toBe("P1");
    expect(v.brand).toBe("ParentBrand");
    expect(v.description).toBe("Parent text.");
    expect(v.mpn).toBe("MPN-A");
    expect(out.find((r) => r.id === "P3")!.item_group_id).toBe("");
  });

  it("never lists a parent that has active variants as a row", () => {
    expect(out.map((r) => r.id)).not.toContain("P1");
    expect(out.find((r) => r.id === "N3")!.image_link).toBe("");
  });
});

describe("feed description", () => {
  const desc = (rows: MivaRawRow[], id: string) => read(buildFeedFromRows(rows).csv).find((r) => r.id === id)!.description;

  it("prefers the category short description over the feed description, as plain text", () => {
    const rows = [
      row({
        productCode: "S1",
        productType: "Normal",
        shortDescription: 'Gentle, silent heat. <span class="red">Official Supplier US Ski Team</span>',
        feedDescription: "Old feed text.",
      }),
    ];
    expect(desc(rows, "S1")).toBe("Gentle, silent heat. Official Supplier US Ski Team");
  });

  it("falls back to the feed description, and a variant borrows its parent's short description", () => {
    const rows = [
      row({ productCode: "F1", productType: "Normal", feedDescription: "Only feed text." }),
      row({ productCode: "PP", productType: "Parent", shortDescription: "Parent short." }),
      row({ productCode: "PP-A", productType: "Variant", parentCode: "PP", active: "false" }),
    ];
    expect(desc(rows, "F1")).toBe("Only feed text.");
    expect(desc(rows, "PP-A")).toBe("Parent short.");
  });
});

describe("plainText", () => {
  it("strips tags, decodes entities and collapses whitespace", () => {
    expect(plainText("  Warm &amp; dry <b>boots</b> .  Two\n lines&nbsp;here  ")).toBe("Warm & dry boots. Two lines here");
    expect(plainText(undefined)).toBe("");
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
