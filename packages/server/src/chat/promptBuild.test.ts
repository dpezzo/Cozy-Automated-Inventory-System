import { describe, it, expect } from "vitest";
import { alpineRules, ALPINE_PHONE } from "./content/alpineRules";
import { buildSystemPrompt, extractContactToken, isBroadAirflowQuestion, CONTACT_TOKEN } from "./prompt";

const content = {
  rules: alpineRules(2026),
  dataSheet: ["Made in the USA."],
  competitor: ["Prices change."],
  products: [{ code: "pro6", name: "PRO 6-Pair", category: "PRO Series", price: 1949, summary: "Six pairs.", features: ["Blower"], specs: "- 120V" }],
  faqs: [{ q: "Blowers vs fans?", a: "Blowers move more air." }],
};

describe("alpine rules", () => {
  it("uses the corrected phone number and never the old ones", () => {
    const rules = alpineRules(2026);
    expect(ALPINE_PHONE).toBe("800-964-3095");
    expect(rules).toContain("800-964-3095");
    expect(rules).not.toContain("864-3095");
    expect(rules).not.toContain("340-1528");
  });

  it("computes the Japan years from the year passed in", () => {
    expect(alpineRules(2026)).toContain("over 15 years");
    expect(alpineRules(2027)).toContain("over 16 years");
  });
});

describe("buildSystemPrompt", () => {
  it("fills in the handoff token and includes every section", () => {
    const prompt = buildSystemPrompt(content);
    expect(prompt).toContain(`the exact token ${CONTACT_TOKEN} on its own line`);
    expect(prompt).not.toContain("{{contact_token}}");
    expect(prompt).toContain("### PRO 6-Pair");
    expect(prompt).toContain("- Product page path: /product/pro6");
    expect(prompt).toContain("- Specifications: 120V");
    expect(prompt).toContain("Q: Blowers vs fans?");
    expect(prompt).toContain("PRODUCT KNOWLEDGE (all 1 products)");
  });

  it("is identical on every call so the prompt cache holds", () => {
    expect(buildSystemPrompt(content)).toBe(buildSystemPrompt(content));
  });

  it("adds approved answers only when there are some", () => {
    expect(buildSystemPrompt(content)).not.toContain("APPROVED ANSWERS");
    const withApproved = buildSystemPrompt({ ...content, approvedAnswers: [{ question: "Hours?", answer: "Weekdays." }] });
    expect(withApproved).toContain("Approved answer: Weekdays.");
  });
});

describe("extractContactToken", () => {
  it("removes the token and flags the handoff", () => {
    expect(extractContactToken(`Our team can help.\n${CONTACT_TOKEN}`)).toEqual({ reply: "Our team can help.", suggestContact: true });
  });
  it("reads the subject from the token so the contact form can open on it", () => {
    expect(extractContactToken("Our team can help.\n[CONTACT_FORM:returns]")).toEqual({ reply: "Our team can help.", suggestContact: true, contactSubject: "Returns" });
    expect(extractContactToken("Sure.\n[CONTACT_FORM:order-status]").contactSubject).toBe("Order Status");
    expect(extractContactToken("Sure.\n[CONTACT_FORM:Product-Support]").contactSubject).toBe("Product Support");
    expect(extractContactToken("Sure.\n[CONTACT_FORM:questions]").contactSubject).toBe("Questions");
    expect(extractContactToken("Sure.\n[CONTACT_FORM:other]").contactSubject).toBe("Other");
    expect(extractContactToken("Sure.\n[CONTACT_FORM:quote]").contactSubject).toBe("Request a Quote");
    expect(extractContactToken("Sure.\n[CONTACT_FORM:shipping]").contactSubject).toBe("Shipping & Freight");
    expect(extractContactToken("Sure.\n[CONTACT_FORM:feedback]").contactSubject).toBe("Feedback");
  });
  it("still hands off, with no subject, when the subject is not one of the form's choices", () => {
    expect(extractContactToken("Sure.\n[CONTACT_FORM:made-up]")).toEqual({ reply: "Sure.", suggestContact: true });
  });
  it("leaves a normal reply alone", () => {
    expect(extractContactToken("Yes, it works in Japan.")).toEqual({ reply: "Yes, it works in Japan.", suggestContact: false });
  });
});

describe("isBroadAirflowQuestion", () => {
  it("matches a general airflow question", () => {
    expect(isBroadAirflowQuestion("How does the airflow work?")).toBe(true);
    expect(isBroadAirflowQuestion("do you use blowers or fans")).toBe(true);
  });
  it("does not match when a product line is named or airflow is not mentioned", () => {
    expect(isBroadAirflowQuestion("Does the PRO series use a blower?")).toBe(false);
    expect(isBroadAirflowQuestion("Is Zephyr airflow strong?")).toBe(false);
    expect(isBroadAirflowQuestion("What colors do you have?")).toBe(false);
  });
});
