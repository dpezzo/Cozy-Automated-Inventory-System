import type { EditableContent } from "./chatApi";

export interface SectionChange {
  section: string;
  added: string[];
  removed: string[];
}

const faqLine = (f: { q: string; a: string }) => `Q: ${f.q} | A: ${f.a}`;
const approvedLine = (f: { question: string; answer: string }) => `Q: ${f.question} | A: ${f.answer}`;
const productLine = (p: { code: string; name: string; price: number | string }) => `${p.name} (${p.code}) $${p.price}`;

export function parseContent(json: string | null | undefined): EditableContent {
  if (!json) return { dataSheet: [], competitor: [], products: [], faqs: [], approvedAnswers: [] };
  const c = JSON.parse(json) as EditableContent;
  return { ...c, approvedAnswers: c.approvedAnswers ?? [] };
}

function sectionLines(c: EditableContent) {
  return {
    "Data sheet lines": c.dataSheet,
    "Competitor wording": c.competitor,
    "Common questions (FAQs)": c.faqs.map(faqLine),
    "Approved answers": (c.approvedAnswers ?? []).map(approvedLine),
    Products: c.products.map((p) => `${productLine(p)} | ${p.summary} | ${(p.features ?? []).join("; ")} | ${p.specs ?? ""}`),
  } as Record<string, string[]>;
}

/** What changes between two sets of answers, section by section. A line that was edited shows as one removed and one added. */
export function diffContent(before: EditableContent | null, after: EditableContent): SectionChange[] {
  const a = sectionLines(before ?? { dataSheet: [], competitor: [], products: [], faqs: [], approvedAnswers: [] });
  const b = sectionLines(after);
  const out: SectionChange[] = [];
  for (const section of Object.keys(b)) {
    const was = a[section] ?? [];
    const now = b[section] ?? [];
    const count = (list: string[]) => list.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());
    const wasCount = count(was);
    const nowCount = count(now);
    const removed = was.filter((l) => {
      const left = nowCount.get(l) ?? 0;
      if (left > 0) { nowCount.set(l, left - 1); return false; }
      return true;
    });
    const added = now.filter((l) => {
      const left = wasCount.get(l) ?? 0;
      if (left > 0) { wasCount.set(l, left - 1); return false; }
      return true;
    });
    if (added.length || removed.length) out.push({ section, added, removed });
  }
  return out;
}

export const linesToText = (lines: string[]) => lines.join("\n");
export const textToLines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
export { productLine };
