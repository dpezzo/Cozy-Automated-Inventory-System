import type { ChatStyle } from "./chatApi";

const channel = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const lum = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
};
const isHex = (v: string) => /^#[0-9a-fA-F]{6}$/.test(v);

/** WCAG contrast between two #rrggbb colors; null when either is not a full color yet (still being typed). */
export function contrastRatio(a: string, b: string): number | null {
  if (!isHex(a) || !isHex(b)) return null;
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

export const PAIRS: { bg: keyof ChatStyle; fg: keyof ChatStyle; what: string }[] = [
  { bg: "primaryColor", fg: "primaryText", what: "Header and launcher text" },
  { bg: "accentColor", fg: "accentText", what: "Send button text" },
  { bg: "panelBackground", fg: "panelText", what: "Chat window text" },
  { bg: "userBubble", fg: "userBubbleText", what: "Visitor's message bubbles" },
  { bg: "botBubble", fg: "botBubbleText", what: "Assistant's message bubbles" },
];
