import { z } from "zod";
import type { PromptContent, ProductEntry } from "./prompt";

/** The part of the bot's content that Cale edits. The locked behavior rules are kept in code, never here. */
const productSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  category: z.string(),
  price: z.union([z.number(), z.string()]),
  summary: z.string(),
  description: z.array(z.string()).optional(),
  features: z.array(z.string()).optional(),
  specs: z.string().optional(),
});

export const editableContentSchema = z.object({
  dataSheet: z.array(z.string()),
  competitor: z.array(z.string()),
  products: z.array(productSchema),
  faqs: z.array(z.object({ q: z.string(), a: z.string() })),
  approvedAnswers: z.array(z.object({ question: z.string().min(1), answer: z.string().min(1) })).optional(),
  /** The price comparison table shown when a shopper asks for one. Alpine rows name a product code; competitor rows carry a typed price. */
  pricingMatrix: z
    .object({
      note: z.string().optional(),
      rows: z.array(z.object({ brandProduct: z.string().min(1), capacity: z.string(), listedPrice: z.string().optional(), productCode: z.string().optional() })),
    })
    .optional(),
});

export type EditableContent = z.infer<typeof editableContentSchema>;

export function parseEditableContent(json: string): EditableContent {
  return editableContentSchema.parse(JSON.parse(json));
}

export function toPromptContent(rules: string, editable: EditableContent): PromptContent {
  // The pricing table is drawn by the widget, not described to the model.
  const { pricingMatrix: _table, ...rest } = editable;
  return { rules, ...rest, products: editable.products as ProductEntry[] };
}

export const OLD_TOLL_FREE = "800-340-1528";
export const CORRECT_PHONE = "800-964-3095";

/**
 * Turns the Replit bot's knowledge file into editable content. The data sheet's old toll-free number is replaced
 * with the correct one; any other phone number left in the text is returned so a person can confirm it.
 */
export function convertReplitKnowledge(raw: unknown): { content: EditableContent; changes: string[]; phoneNumbersToConfirm: string[] } {
  const src = raw as Record<string, unknown>;
  const changes: string[] = [];
  const fixLine = (line: string) => {
    if (!line.includes(OLD_TOLL_FREE)) return line;
    changes.push(`Replaced ${OLD_TOLL_FREE} with ${CORRECT_PHONE} in: ${line.slice(0, 80)}`);
    return line.split(OLD_TOLL_FREE).join(CORRECT_PHONE);
  };
  const content = editableContentSchema.parse({
    dataSheet: ((src.dataSheet as string[] | undefined) ?? []).map(fixLine),
    competitor: ((src.competitorData as string[] | undefined) ?? []).map(fixLine),
    products: src.products ?? [],
    faqs: src.faqs ?? [],
    pricingMatrix: src.pricingMatrix ?? undefined,
  });
  const text = JSON.stringify(content);
  const found = new Set((text.match(/(?:\+?1[-. ]?)?\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/g) ?? []).map((s) => s.trim()));
  found.delete(CORRECT_PHONE);
  return { content, changes, phoneNumbersToConfirm: [...found] };
}
