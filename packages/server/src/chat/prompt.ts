/**
 * Builds the system prompt: locked behavior rules first (they never change between calls, so they cache),
 * then the editable content. Everything here is deterministic: no dates, no random order.
 */
export interface ProductEntry {
  code: string;
  name: string;
  category: string;
  price: number | string;
  summary: string;
  description?: string[];
  features?: string[];
  specs?: string;
}

export interface PromptContent {
  /** The locked rules text, with {{contact_token}} where the handoff token goes. */
  rules: string;
  dataSheet: string[];
  competitor: string[];
  products: ProductEntry[];
  faqs: { q: string; a: string }[];
  /** Exact answers Cale approved for specific questions. */
  approvedAnswers?: { question: string; answer: string }[];
}

export const CONTACT_TOKEN = "[CONTACT_FORM]";

export function buildSystemPrompt(content: PromptContent): string {
  const rules = content.rules.split("{{contact_token}}").join(CONTACT_TOKEN);
  const productLines = content.products
    .map((p) => {
      const parts = [`### ${p.name}`, `- Category: ${p.category}`, `- Price: $${p.price}`, `- Product page path: /product/${p.code}`, `- Summary: ${p.summary}`];
      if (p.description?.length) parts.push(`- Description: ${p.description.join(" ")}`);
      if (p.features?.length) parts.push(`- Features: ${p.features.join("; ")}`);
      if (p.specs) parts.push(`- Specifications: ${p.specs.replace(/^- /, "")}`);
      return parts.join("\n");
    })
    .join("\n\n");
  const faqLines = content.faqs.map((f) => `Q: ${f.q}\nA: ${f.a}`).join("\n\n");
  const bullets = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n");
  const sections = [
    rules,
    `COMPANY & PRODUCT LINE DATA SHEET:\n${bullets(content.dataSheet)}`,
    `COMPETITOR & PRICING REFERENCE:\n${bullets(content.competitor)}`,
    `PRODUCT KNOWLEDGE (all ${content.products.length} products):\n${productLines}`,
    `COMMON QUESTIONS:\n${faqLines}`,
  ];
  if (content.approvedAnswers?.length) {
    const approved = content.approvedAnswers.map((a) => `Question: ${a.question}\nApproved answer: ${a.answer}`).join("\n\n");
    sections.push(`APPROVED ANSWERS (use these answers, in your own short words, whenever a shopper asks the same thing):\n${approved}`);
  }
  return sections.join("\n");
}

/** The choices on the contact form's "What can we help you with?" list, keyed by the short name the bot writes in its token. */
export const CONTACT_SUBJECTS: Record<string, string> = {
  questions: "Questions",
  quote: "Request a Quote",
  "order-status": "Order Status",
  shipping: "Shipping & Freight",
  returns: "Returns",
  "product-support": "Product Support",
  feedback: "Feedback",
  other: "Other",
};

const CONTACT_TOKEN_RE = /\[CONTACT_FORM(?::\s*([A-Za-z-]+)\s*)?\]/g;

/** Splits the handoff token (plain, or with a subject such as [CONTACT_FORM:returns]) off a reply. */
export function extractContactToken(reply: string): { reply: string; suggestContact: boolean; contactSubject?: string } {
  let subject: string | undefined;
  let found = false;
  const cleaned = reply.replace(CONTACT_TOKEN_RE, (_m, key?: string) => {
    found = true;
    const label = key ? CONTACT_SUBJECTS[key.toLowerCase()] : undefined;
    if (label && !subject) subject = label;
    return "";
  });
  if (!found) return { reply: reply.trim(), suggestContact: false };
  return { reply: cleaned.trim(), suggestContact: true, ...(subject ? { contactSubject: subject } : {}) };
}

/** Questions about airflow in general (no product line named) get a fixed answer without calling the model. */
export function isBroadAirflowQuestion(input: string): boolean {
  const normalized = input.toLowerCase();
  const mentionsAirflow = /\b(?:air\s*flow|blower|fan)s?\b/.test(normalized);
  const namesSpecificLine = /\b(?:pro(?: series)?|black diamond|zephyr|fire(?:\s*&\s*|\s+and\s+|\s+)rescue|230v)\b/.test(normalized);
  return mentionsAirflow && !namesSpecificLine;
}
