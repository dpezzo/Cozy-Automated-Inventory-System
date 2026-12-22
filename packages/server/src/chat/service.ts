import { alpineRules, BROAD_AIRFLOW_REPLY } from "./content/alpineRules";
import { parseEditableContent, toPromptContent } from "./content";
import { createChatEngine, type ChatMeta, type ChatRecord, type ChatResult } from "./engine";
import { DailyCap, WindowLimiter } from "./limits";
import type { ChatModel } from "./model";
import { buildSystemPrompt } from "./prompt";
import { getMonthlyCapUsd, isChatEnabled } from "./chatSettings";
import type { ChatStore } from "./store";
import { storeOf, type ChatTarget } from "./targets";

export interface ChatServiceOptions {
  store: ChatStore;
  /** Null when no AI key is configured: every chat then gets the "not available" answer instead of crashing. */
  model: ChatModel | null;
  dailyCapPerTarget?: number;
  perVisitorPerMinute?: number;
  now?: () => number;
  /** Test hooks. */
  isEnabled?: (target: ChatTarget) => Promise<boolean>;
  monthlyCapUsd?: () => Promise<number>;
}

/** Locked behavior rules per store. A store with no rules yet cannot be switched on. */
function rulesFor(target: ChatTarget, year: number): { rules: string; airflowReply?: string } | null {
  if (storeOf(target) === "alpine") return { rules: alpineRules(year), airflowReply: BROAD_AIRFLOW_REPLY };
  return null;
}

export function monthStartIso(now: number): string {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
}

export function createChatService(options: ChatServiceOptions) {
  const now = options.now ?? Date.now;
  const perVisitor = new WindowLimiter(options.perVisitorPerMinute ?? 10, 60_000, now);
  const dailyCap = new DailyCap(options.dailyCapPerTarget ?? 500, now);
  const engines = new Map<ChatTarget, ReturnType<typeof createChatEngine>>();
  // The built prompt is reused until the published content changes.
  const prompts = new Map<ChatTarget, { versionId: string; year: number; prompt: string }>();

  async function loadPrompt(target: ChatTarget): Promise<string | null> {
    const year = new Date(now()).getUTCFullYear();
    const published = await options.store.getPublishedContent(target);
    const base = rulesFor(target, year);
    if (!published || !base) return null;
    const cached = prompts.get(target);
    if (cached && cached.versionId === published.id && cached.year === year) return cached.prompt;
    const prompt = buildSystemPrompt(toPromptContent(base.rules, parseEditableContent(published.content)));
    prompts.set(target, { versionId: published.id, year, prompt });
    return prompt;
  }

  function engineFor(target: ChatTarget) {
    const existing = engines.get(target);
    if (existing) return existing;
    const base = rulesFor(target, new Date(now()).getUTCFullYear());
    const model = options.model;
    const engine = createChatEngine({
      target,
      model: model ?? { name: "none", complete: async () => { throw new Error("No AI model is configured."); } },
      systemPrompt: async () => {
        const prompt = await loadPrompt(target);
        if (!prompt) throw new Error("No published content for this target.");
        return prompt;
      },
      isEnabled: async () => {
        if (!model || !base) return false;
        if (!(await (options.isEnabled ?? isChatEnabled)(target))) return false;
        return (await options.store.getPublishedContent(target)) !== null;
      },
      perVisitor,
      dailyCap,
      spendAllowed: async () => {
        const cap = await (options.monthlyCapUsd ?? getMonthlyCapUsd)();
        return (await options.store.spendSince(monthStartIso(now()))) < cap;
      },
      airflowReply: base?.airflowReply,
      record: async (r: ChatRecord) => {
        if (!r.meta) return;
        await options.store.recordExchange({
          conversationId: r.meta.conversationId,
          target,
          origin: r.meta.origin,
          pageUrl: r.meta.pageUrl,
          visitorHash: r.meta.visitorHash,
          model: r.model,
          userMessage: r.messages.at(-1)?.content ?? "",
          reply: r.reply,
          suggestContact: r.suggestContact,
          usage: r.usage,
          costUsd: r.costUsd,
        });
      },
    });
    engines.set(target, engine);
    return engine;
  }

  return {
    handle(target: ChatTarget, input: { messages: unknown; visitorKey: string; meta?: ChatMeta }): Promise<ChatResult> {
      return engineFor(target)(input);
    },
  };
}

export type ChatService = ReturnType<typeof createChatService>;
