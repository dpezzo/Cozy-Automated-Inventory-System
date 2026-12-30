import { z } from "zod";
import { getRepository } from "../db";
import { storeOf, type ChatTarget, type ChatStore } from "./targets";

/**
 * How the chat widget looks on a website. Each target has its own look because the websites differ; the widget
 * reads it when the page loads. Colors are plain #rrggbb so a bad value can never inject markup into a page, and
 * every text and background pair must reach 4.5:1 contrast (WCAG AA) before it can be saved.
 */
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a color like #1e1e1e");

export const FONT_CHOICES = ["inherit", "system", "serif", "oswald", "opensans"] as const;
export const FONT_STACKS: Record<(typeof FONT_CHOICES)[number], string> = {
  inherit: "inherit",
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  oswald: "Oswald, 'Open Sans', Arial, sans-serif",
  // "Alpine Catalog Open Sans" is the face alpinedryers.com loads; plain Open Sans is the fallback for other pages.
  opensans: "'Alpine Catalog Open Sans', 'Open Sans', system-ui, -apple-system, 'Segoe UI', Arial, sans-serif",
};

/** Header images the hub serves itself (see avatars.ts). */
export const HOSTED_AVATAR = /^\/api\/chat\/avatar\/[a-z0-9-]{1,30}\.svg$/;

export const styleSchema = z.object({
  primaryColor: hex,
  primaryText: hex,
  accentColor: hex,
  accentText: hex,
  panelBackground: hex,
  panelText: hex,
  userBubble: hex,
  userBubbleText: hex,
  botBubble: hex,
  botBubbleText: hex,
  fontFamily: z.enum(FONT_CHOICES),
  // Titles, buttons and the launcher can use a different face from the answers, and can be set in capitals.
  headingFontFamily: z.enum(["same", ...FONT_CHOICES]).default("same"),
  uppercaseHeadings: z.boolean().default(false),
  buttonShape: z.enum(["pill", "square"]).default("pill"),
  tagline: z.string().trim().min(1).max(80).default("AI assistant"),
  launcherGlow: z.boolean().default(false),
  assistantName: z.string().trim().min(1).max(40),
  // The bold title in the chat header. Left blank on older saved looks: the store default fills it in (see getStyle).
  headerTitle: z.string().trim().min(1).max(60).optional(),
  launcherText: z.string().trim().min(1).max(40),
  greeting: z.string().trim().min(1).max(300),
  avatarUrl: z.union([
    z.literal(""),
    z.string().regex(HOSTED_AVATAR),
    z.string().url().max(300).startsWith("https://", "Use an https:// image address"),
  ]),
  position: z.enum(["right", "left"]),
  cornerRadius: z.number().int().min(0).max(24),
});
export type ChatStyle = z.infer<typeof styleSchema>;

export const DEFAULT_STYLES: Record<ChatStore, ChatStyle> = {
  // Alpine Dryers: Dan's Replit design (charcoal header, orange accents, Oswald capitals over Open Sans answers). The
  // orange is #c94a0a rather than Replit's #f26422 so white text on it and orange links on white both reach 4.5:1.
  alpine: {
    primaryColor: "#1e1e1e", primaryText: "#ffffff",
    accentColor: "#c94a0a", accentText: "#ffffff",
    panelBackground: "#f9fafb", panelText: "#1e1e1e",
    userBubble: "#c94a0a", userBubbleText: "#ffffff",
    botBubble: "#ffffff", botBubbleText: "#1e1e1e",
    fontFamily: "opensans",
    headingFontFamily: "oswald",
    uppercaseHeadings: true,
    buttonShape: "square",
    tagline: "Alpine Dryers AI assistant",
    launcherGlow: true,
    headerTitle: "Alpine Dryers Assistant",
    assistantName: "Quinn",
    launcherText: "Chat With Questions",
    greeting: "Hi! I'm {name}, the Alpine Dryers AI assistant. Ask me anything about our boot, glove & gear dryers: sizes, prices, which model fits your needs.",
    avatarUrl: "/api/chat/avatar/alpine.svg", position: "right", cornerRadius: 16,
  },
  cozy: {
    primaryColor: "#9d1c20", primaryText: "#ffffff",
    accentColor: "#333333", accentText: "#ffffff",
    panelBackground: "#ffffff", panelText: "#262220",
    userBubble: "#9d1c20", userBubbleText: "#ffffff",
    botBubble: "#f5f1ec", botBubbleText: "#262220",
    fontFamily: "inherit",
    headingFontFamily: "same",
    uppercaseHeadings: false,
    buttonShape: "pill",
    tagline: "CozyWinters AI assistant",
    launcherGlow: false,
    headerTitle: "CozyWinters Assistant",
    assistantName: "Winnie",
    launcherText: "Questions? Chat with us",
    greeting: "Hi! I'm {name}, the CozyWinters AI assistant. Ask me anything about our products.",
    avatarUrl: "", position: "right", cornerRadius: 10,
  },
};

const channel = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
function luminance(hexColor: string): number {
  const n = parseInt(hexColor.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
/** WCAG contrast ratio between two #rrggbb colors, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const PAIRS: [keyof ChatStyle, keyof ChatStyle, string][] = [
  ["primaryColor", "primaryText", "the header and launcher text"],
  ["accentColor", "accentText", "the Send button text"],
  ["panelBackground", "panelText", "the chat window text"],
  ["userBubble", "userBubbleText", "the visitor's message bubbles"],
  ["botBubble", "botBubbleText", "the assistant's message bubbles"],
  ["botBubble", "accentColor", "the links inside the assistant's answers"],
];

/** Pairs that fall below 4.5:1, so a person is told which color to fix. Empty means every pair passes. */
export function contrastProblems(style: ChatStyle): { background: string; text: string; ratio: number; what: string }[] {
  const out = [];
  for (const [bg, fg, what] of PAIRS) {
    const ratio = contrastRatio(style[bg] as string, style[fg] as string);
    if (ratio < 4.5) out.push({ background: bg, text: fg, ratio: Math.round(ratio * 100) / 100, what });
  }
  return out;
}

const styleKey = (target: ChatTarget) => `chat_style:${target}`;

/** The saved look for a target, or the store's default when nothing is saved or the saved value is no longer valid. */
export async function getStyle(target: ChatTarget): Promise<ChatStyle> {
  const raw = await getRepository().getAppSetting(styleKey(target));
  if (raw) {
    try {
      const parsed = styleSchema.safeParse(JSON.parse(raw));
      // Greetings saved before the {name} token existed named the bot outright; turn that into the token.
      if (parsed.success) parsed.data.greeting = parsed.data.greeting.replace(/^(Hi! I'm )(Aspen|Winnie)(,)/, "$1{name}$3");
      if (parsed.success) return { ...parsed.data, headerTitle: parsed.data.headerTitle ?? DEFAULT_STYLES[storeOf(target)].headerTitle };
    } catch {
      // fall through to the default
    }
  }
  return DEFAULT_STYLES[storeOf(target)];
}

export async function isStyleCustomized(target: ChatTarget): Promise<boolean> {
  return !!(await getRepository().getAppSetting(styleKey(target)));
}

export class StyleError extends Error {}

export async function setStyle(target: ChatTarget, input: unknown): Promise<ChatStyle> {
  const parsed = styleSchema.safeParse(input);
  if (!parsed.success) {
    throw new StyleError(parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "style"}: ${i.message}`).join("; "));
  }
  const problems = contrastProblems(parsed.data);
  if (problems.length > 0) {
    throw new StyleError(`Not enough contrast (needs 4.5 to 1): ${problems.map((p) => `${p.what} is ${p.ratio} to 1`).join("; ")}.`);
  }
  await getRepository().setAppSetting(styleKey(target), JSON.stringify(parsed.data));
  return parsed.data;
}

export async function resetStyle(target: ChatTarget): Promise<void> {
  await getRepository().setAppSetting(styleKey(target), "");
}
