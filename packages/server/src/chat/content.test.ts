import { describe, it, expect } from "vitest";
import { convertReplitKnowledge, parseEditableContent, toPromptContent } from "./content";

const replit = {
  products: [{ code: "pro6", name: "PRO 6-Pair", category: "PRO Series", price: 1949, summary: "Six pairs.", description: [], features: [], specs: "- 120V" }],
  faqs: [{ q: "Blowers?", a: "Yes." }],
  dataSheet: ["Phone: 800-340-1528 (or +1-916-933-6936 international).", "Made in the USA."],
  competitorData: ["Prices change."],
  pricingMatrix: { rows: [] },
};

describe("convertReplitKnowledge", () => {
  it("fixes the old toll-free number and flags the other phone number for a person to confirm", () => {
    const { content, changes, phoneNumbersToConfirm } = convertReplitKnowledge(replit);
    expect(content.dataSheet[0]).toContain("800-964-3095");
    expect(content.dataSheet[0]).not.toContain("340-1528");
    expect(changes).toHaveLength(1);
    expect(phoneNumbersToConfirm.join(" ")).toContain("916-933-6936");
    expect(phoneNumbersToConfirm.join(" ")).not.toContain("964-3095");
  });

  it("keeps the pricing table so the widget can show it (the later price-comparison file will refresh its rows)", () => {
    expect(convertReplitKnowledge(replit).content.pricingMatrix).toEqual({ rows: [] });
    expect(convertReplitKnowledge({ ...replit, pricingMatrix: undefined }).content.pricingMatrix).toBeUndefined();
  });

  it("rejects knowledge with a broken product", () => {
    expect(() => convertReplitKnowledge({ ...replit, products: [{ name: "No code" }] })).toThrow();
  });
});

describe("editable content", () => {
  it("round-trips through JSON and joins the locked rules", () => {
    const { content } = convertReplitKnowledge(replit);
    const parsed = parseEditableContent(JSON.stringify(content));
    const prompt = toPromptContent("RULES", parsed);
    expect(prompt.rules).toBe("RULES");
    expect(prompt.products[0]?.code).toBe("pro6");
    // the table is drawn by the widget, so it is not described to the model
    expect(Object.keys(prompt)).not.toContain("pricingMatrix");
  });

  it("refuses content that is not valid", () => {
    expect(() => parseEditableContent("{}")).toThrow();
    expect(() => parseEditableContent("not json")).toThrow();
  });
});
