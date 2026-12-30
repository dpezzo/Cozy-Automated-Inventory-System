/**
 * Web client for the chatbot admin screens (T30). Kept in its own file so the hub's main api.ts is not touched.
 * Every call names exactly one of the four targets in the URL; nothing here ever picks a target for the person.
 */
export const CHAT_TARGETS = ["alpine-live", "alpine-dev", "cozy-live", "cozy-dev"] as const;
export type ChatTarget = (typeof CHAT_TARGETS)[number];
export type ChatStoreName = "alpine" | "cozy";
export type ChatEnvironment = "live" | "dev";

export function isChatTarget(value: unknown): value is ChatTarget {
  return typeof value === "string" && (CHAT_TARGETS as readonly string[]).includes(value);
}
export const storeOf = (t: ChatTarget): ChatStoreName => (t.startsWith("alpine") ? "alpine" : "cozy");
export const environmentOf = (t: ChatTarget): ChatEnvironment => (t.endsWith("-live") ? "live" : "dev");
export const targetOf = (store: ChatStoreName, env: ChatEnvironment): ChatTarget => `${store}-${env}` as ChatTarget;
/** The text a person types to confirm a risky change, for example "ALPINE LIVE". Must match the server's label. */
export const targetLabel = (t: ChatTarget): string => `${storeOf(t).toUpperCase()} ${environmentOf(t) === "live" ? "LIVE" : "TEST ONLY"}`;

export class ChatApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/chat-admin${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    credentials: "include",
  });
  if (!res.ok) {
    let body: { error?: string; message?: string } = {};
    try {
      body = await res.json();
    } catch {
      // fall through with an empty body
    }
    if (res.status === 401 && body.error === "AUTHENTICATION_REQUIRED") window.dispatchEvent(new Event("session-expired"));
    throw new ChatApiError(res.status, body.error ?? "UNKNOWN", body.message ?? res.statusText);
  }
  return res.json() as Promise<T>;
}

/** One answer from the Answers screen's test box. Nothing here is saved as a transcript. */
export interface ImportReplitResult {
  id: string;
  counts: { products: number; faqs: number; dataSheet: number; competitor: number };
  changes: string[];
  phoneNumbersToConfirm: string[];
}

export interface TestChatReply {
  reply: string;
  suggestContact: boolean;
  shortcut?: boolean;
  model?: string;
  costUsd?: number | null;
  tested: { source: "draft" | "published"; versionId: string; savedAt: string };
}

const send = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export interface TargetSummary {
  target: ChatTarget;
  label: string;
  store: ChatStoreName;
  environment: ChatEnvironment;
  enabled: boolean;
  retentionDays: number;
}
export interface TargetsResponse {
  targets: TargetSummary[];
  monthlyCapUsd: number;
  spendThisMonthUsd: number;
}
export interface TargetStats {
  conversations: number;
  messages: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  contactCount: number;
  flaggedCount: number;
}
export interface Overview {
  target: ChatTarget;
  label: string;
  enabled: boolean;
  retentionDays: number;
  monthlyCapUsd: number;
  /** Extra dollars past the cap before the bots stop. */
  capBufferUsd: number;
  /** Who is emailed when spending reaches the cap and the hard stop. */
  alertEmails: string[];
  spendThisMonthUsd: number;
  last30Days: TargetStats;
  topQuestions: { question: string; count: number }[];
  hasPublished: boolean;
  hasDraft: boolean;
}
export interface ConversationSummary {
  id: string;
  target: ChatTarget;
  origin: string;
  pageUrl: string | null;
  /** Where the chat came from (looked up from the IP when it started; the IP is never saved). Empty for older chats. */
  country: string | null;
  region: string | null;
  city: string | null;
  /** Short code for the visitor, so repeat visitors can be spotted. */
  visitor: string | null;
  /** First name the shopper typed into the chat window; not checked, display only. */
  visitorName: string | null;
  /** The visitor's IP address; null for chats saved before it was kept. */
  ip: string | null;
  model: string | null;
  messageCount: number;
  costUsd: number;
  endedInContact: boolean;
  startedAt: string;
  lastMessageAt: string;
  firstQuestion: string | null;
  flaggedCount: number;
}
export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  feedback: string | null;
  flagged: boolean;
  flagNote: string | null;
  createdAt: string;
}
export interface ConversationListQuery {
  search?: string;
  flagged?: boolean;
  contact?: boolean;
  limit?: number;
  offset?: number;
}

export interface FaqItem {
  q: string;
  a: string;
}
export interface ApprovedAnswer {
  question: string;
  answer: string;
}
/** Products are shown but not edited here; they are kept exactly as they are when a draft is saved. */
export interface ProductItem {
  code: string;
  name: string;
  category: string;
  price: number | string;
  summary: string;
  description?: string[];
  features?: string[];
  specs?: string;
}
export interface EditableContent {
  dataSheet: string[];
  competitor: string[];
  products: ProductItem[];
  faqs: FaqItem[];
  approvedAnswers?: ApprovedAnswer[];
}
export interface VersionRow {
  id: string;
  status: "draft" | "published";
  note: string | null;
  createdBy: string;
  createdAt: string;
}
export interface VersionWithContent extends VersionRow {
  content: string;
}
export interface ContentResponse {
  published: VersionWithContent | null;
  draft: VersionWithContent | null;
  versions: VersionRow[];
}
export interface AuditRow {
  id: string;
  actor: string;
  action: string;
  detail: string | null;
  createdAt: string;
}

export const FONT_CHOICES = ["inherit", "system", "serif", "oswald", "opensans"] as const;
export type FontChoice = (typeof FONT_CHOICES)[number];
export const FONT_LABELS: Record<FontChoice, string> = {
  inherit: "Same font as the website",
  system: "Plain system font",
  serif: "Serif (Georgia)",
  oswald: "Oswald (condensed headings)",
  opensans: "Open Sans (the Alpine Dryers site text)",
};
export const FONT_STACKS: Record<FontChoice, string> = {
  inherit: "inherit",
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  oswald: "Oswald, 'Open Sans', Arial, sans-serif",
  opensans: "'Alpine Catalog Open Sans', 'Open Sans', system-ui, -apple-system, 'Segoe UI', Arial, sans-serif",
};
export interface ChatStyle {
  primaryColor: string;
  primaryText: string;
  accentColor: string;
  accentText: string;
  panelBackground: string;
  panelText: string;
  userBubble: string;
  userBubbleText: string;
  botBubble: string;
  botBubbleText: string;
  fontFamily: FontChoice;
  headingFontFamily: "same" | FontChoice;
  uppercaseHeadings: boolean;
  buttonShape: "pill" | "square";
  tagline: string;
  launcherGlow: boolean;
  assistantName: string;
  headerTitle?: string;
  launcherText: string;
  greeting: string;
  avatarUrl: string;
  position: "right" | "left";
  cornerRadius: number;
}
export interface StyleResponse {
  style: ChatStyle;
  defaults: ChatStyle;
  customized: boolean;
  problems: { background: string; text: string; ratio: number; what: string }[];
}

const t = (target: ChatTarget) => `/${encodeURIComponent(target)}`;

export const chatApi = {
  targets: () => call<TargetsResponse>("/targets"),
  overview: (target: ChatTarget) => call<Overview>(`${t(target)}/overview`),
  conversations: (target: ChatTarget, q: ConversationListQuery) => {
    const p = new URLSearchParams();
    if (q.search) p.set("search", q.search);
    if (q.flagged) p.set("flagged", "1");
    if (q.contact) p.set("contact", "1");
    p.set("limit", String(q.limit ?? 50));
    p.set("offset", String(q.offset ?? 0));
    return call<{ rows: ConversationSummary[]; total: number }>(`${t(target)}/conversations?${p}`);
  },
  conversation: (target: ChatTarget, id: string) =>
    call<{ conversation: ConversationSummary; messages: ChatMessage[] }>(`${t(target)}/conversations/${encodeURIComponent(id)}`),
  flag: (target: ChatTarget, messageId: string, flagged: boolean, note?: string) =>
    call<{ ok: true }>(`${t(target)}/messages/${encodeURIComponent(messageId)}/flag`, send("POST", { flagged, note })),
  deleteConversation: (target: ChatTarget, id: string, confirmTarget: string) =>
    call<{ ok: true }>(`${t(target)}/conversations/${encodeURIComponent(id)}`, send("DELETE", { confirmTarget })),
  content: (target: ChatTarget) => call<ContentResponse>(`${t(target)}/content`),
  version: (target: ChatTarget, id: string) => call<VersionWithContent>(`${t(target)}/content/versions/${encodeURIComponent(id)}`),
  saveDraft: (target: ChatTarget, content: EditableContent, note: string) =>
    call<{ id: string }>(`${t(target)}/content/draft`, send("PUT", { content, note })),
  publish: (target: ChatTarget, versionId: string, confirmTarget: string) =>
    call<{ id: string }>(`${t(target)}/content/publish`, send("POST", { versionId, confirmTarget })),
  restore: (target: ChatTarget, versionId: string, confirmTarget: string) =>
    call<{ id: string }>(`${t(target)}/content/restore`, send("POST", { versionId, confirmTarget })),
  testChat: (target: ChatTarget, source: "draft" | "published", messages: { role: "user" | "assistant"; content: string }[]) =>
    call<TestChatReply>(`${t(target)}/test-chat`, send("POST", { source, messages })),
  copyFrom: (target: ChatTarget, fromTarget: ChatTarget) =>
    call<{ id: string }>(`${t(target)}/content/copy-from`, send("POST", { fromTarget })),
  importReplit: (target: ChatTarget, knowledge: unknown) =>
    call<ImportReplitResult>(`${t(target)}/content/import-replit`, send("POST", { knowledge })),
  saveSettings: (target: ChatTarget, body: { enabled?: boolean; retentionDays?: number; confirmTarget: string }) =>
    call<{ enabled: boolean; retentionDays: number; changes: string[] }>(`${t(target)}/settings`, send("PUT", body)),
  saveMonthlyCap: (usd: number, confirm: string, bufferUsd?: number, alertEmails?: string[]) =>
    call<{ monthlyCapUsd: number; capBufferUsd: number; alertEmails: string[] }>("/monthly-cap", send("PUT", { usd, confirm, bufferUsd, alertEmails })),
  style: (target: ChatTarget) => call<StyleResponse>(`${t(target)}/style`),
  saveStyle: (target: ChatTarget, style: ChatStyle, confirmTarget?: string) =>
    call<{ style: ChatStyle }>(`${t(target)}/style`, send("PUT", { style, confirmTarget })),
  resetStyle: (target: ChatTarget, confirmTarget?: string) =>
    call<{ style: ChatStyle }>(`${t(target)}/style/reset`, send("POST", { confirmTarget })),
  copyStyle: (target: ChatTarget, fromTarget: ChatTarget, confirmTarget?: string) =>
    call<{ style: ChatStyle }>(`${t(target)}/style/copy-from`, send("POST", { fromTarget, confirmTarget })),
  audit: (target: ChatTarget) => call<{ rows: AuditRow[] }>(`${t(target)}/audit?limit=100`),
};

/** The page path a chat started on, or null when it was not saved or is not a web address. */
export function pagePath(pageUrl: string | null): string | null {
  if (!pageUrl) return null;
  try {
    return new URL(pageUrl).pathname || "/";
  } catch {
    return null;
  }
}

/** Where a chat came from. "short" is for the list (region and country), "full" adds the city. Null when unknown. */
export function locationLabel(c: Pick<ConversationSummary, "country" | "region" | "city">, style: "short" | "full" = "full"): string | null {
  const parts = style === "full" ? [c.city, c.region, c.country] : [c.region, c.country];
  const text = parts.filter(Boolean).join(", ");
  return text || null;
}
