import { alpineRules, BROAD_AIRFLOW_REPLY } from "./content/alpineRules";
import { parseEditableContent, toPromptContent } from "./content";
import { createChatEngine, MESSAGES, type ChatMeta, type ChatRecord, type ChatResult } from "./engine";
import { DailyCap, WindowLimiter } from "./limits";
import { ModelBusyError, type ChatModel } from "./model";
import { costUsd } from "./pricing";
import { buildSystemPrompt, extractContactToken, isBroadAirflowQuestion } from "./prompt";
import { buildPricingMatrix, shouldIncludePricingMatrix, type PricingMatrix } from "./pricingMatrix";
import { validateMessages } from "./validation";
import { getCapBufferUsd, getMonthlyCapUsd, isChatEnabled } from "./chatSettings";
import { alertOncePerMonth, sendCapAlertEmail, type SendCapAlert } from "./capAlerts";
import { getStyle } from "./style";
import type { ChatStore } from "./store";
import { storeOf, type ChatTarget } from "./targets";

export interface ChatServiceOptions {
  store: ChatStore;
  /** Null when no AI key is configured: every chat then gets the "not available" answer instead of crashing. */
  model: ChatModel | null;
  /** Builds a model by name for the admin test box (compare models). Absent or null means that model is not allowed. */
  modelFor?: (name: string) => ChatModel | null;
  dailyCapPerTarget?: number;
  perVisitorPerMinute?: number;
  now?: () => number;
  /** Test hooks. */
  isEnabled?: (target: ChatTarget) => Promise<boolean>;
  monthlyCapUsd?: () => Promise<number>;
  capBufferUsd?: () => Promise<number>;
  /** Test hook: replaces the real spending-alert email. */
  sendCapAlert?: SendCapAlert;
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

/** The result of one try in the admin test box. Test chats are never saved as transcripts. */
export interface TestChatResult {
  status: number;
  body: { reply?: string; suggestContact?: boolean; contactSubject?: string; shortcut?: boolean; model?: string; costUsd?: number | null; pricingMatrix?: PricingMatrix; error?: string };
}

export function createChatService(options: ChatServiceOptions) {
  const now = options.now ?? Date.now;
  // Admin test box: a small per-person limit and a low parallel cap, separate from the public visitor limits.
  const testLimiter = new WindowLimiter(20, 60_000, now);
  let testInFlight = 0;
  const perVisitor = new WindowLimiter(options.perVisitorPerMinute ?? 10, 60_000, now);
  const dailyCap = new DailyCap(options.dailyCapPerTarget ?? 500, now);
  const engines = new Map<ChatTarget, ReturnType<typeof createChatEngine>>();

  /**
   * The monthly cap is a warning, not a wall: reaching it emails the alert list once and the bots keep answering. They
   * stop only at the hard stop (the cap plus the extra room), which also emails once. Both alerts reset each month.
   */
  async function spendGate(): Promise<boolean> {
    const cap = await (options.monthlyCapUsd ?? getMonthlyCapUsd)();
    const buffer = await (options.capBufferUsd ?? getCapBufferUsd)();
    const hardStop = cap + buffer;
    const spend = await options.store.spendSince(monthStartIso(now()));
    if (spend >= cap) {
      const monthKey = new Date(now()).toISOString().slice(0, 7);
      const send = options.sendCapAlert ?? sendCapAlertEmail;
      const level = spend >= hardStop ? "hard" : "cap";
      try {
        await alertOncePerMonth({ level, spendUsd: spend, capUsd: cap, hardStopUsd: hardStop }, monthKey, send);
      } catch (err) {
        console.error("Chatbot spending alert failed:", err instanceof Error ? err.message : err);
      }
    }
    return spend < hardStop;
  }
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
        // The bot's name is the Appearance setting, so renaming it there changes it here too.
        return prompt.split("{{assistant_name}}").join((await getStyle(target)).assistantName);
      },
      isEnabled: async () => {
        if (!model || !base) return false;
        if (!(await (options.isEnabled ?? isChatEnabled)(target))) return false;
        return (await options.store.getPublishedContent(target)) !== null;
      },
      perVisitor,
      dailyCap,
      spendAllowed: spendGate,
      airflowReply: base?.airflowReply,
      pricingMatrix: async (latest) => {
        if (!shouldIncludePricingMatrix(latest)) return undefined;
        const published = await options.store.getPublishedContent(target);
        return published ? buildPricingMatrix(parseEditableContent(published.content)) : undefined;
      },
      record: async (r: ChatRecord) => {
        if (!r.meta) return;
        await options.store.recordExchange({
          conversationId: r.meta.conversationId,
          target,
          origin: r.meta.origin,
          pageUrl: r.meta.pageUrl,
          visitorHash: r.meta.visitorHash,
          location: r.meta.location ?? null,
          visitorName: r.meta.visitorName ?? null,
          ip: r.meta.ip ?? null,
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

  /**
   * Answers one test question using the given content (a draft or the published version) with the store's locked
   * rules. Works even when the target is switched off, because its purpose is trying answers before they go live.
   * It still obeys the monthly spend cap. Nothing is saved to the transcripts.
   */
  async function testChat(target: ChatTarget, input: { contentJson: string; messages: unknown; key: string; modelName?: string }): Promise<TestChatResult> {
    const checked = validateMessages(input.messages);
    if (!checked.ok) return { status: 400, body: { error: checked.error } };
    const base = rulesFor(target, new Date(now()).getUTCFullYear());
    if (!base) return { status: 409, body: { error: "This store has no locked behavior rules yet, so it cannot be tested." } };
    if (!options.model) return { status: 503, body: { error: "No AI key is set on this server, so the test box cannot answer yet." } };
    const chosen = input.modelName ? (options.modelFor?.(input.modelName) ?? null) : options.model;
    if (!chosen) return { status: 400, body: { error: "That model is not available for testing." } };
    if (!testLimiter.allow(input.key)) return { status: 429, body: { error: MESSAGES.tooFast } };
    if (!(await spendGate())) return { status: 503, body: { error: "The chatbot hard stop on monthly AI spending has been reached." } };
    if (testInFlight >= 2) return { status: 503, body: { error: MESSAGES.busy } };

    const latest = checked.messages.at(-1)?.content ?? "";
    if (base.airflowReply && isBroadAirflowQuestion(latest)) {
      return { status: 200, body: { reply: base.airflowReply, suggestContact: false, shortcut: true, costUsd: 0 } };
    }
    let system: string;
    try {
      system = buildSystemPrompt(toPromptContent(base.rules, parseEditableContent(input.contentJson)));
    } catch {
      return { status: 400, body: { error: "That version's content could not be read." } };
    }
    testInFlight += 1;
    try {
      const result = await chosen.complete({ system, messages: checked.messages, maxTokens: 1024 });
      if (result.refused) return { status: 502, body: { error: MESSAGES.unavailable } };
      const { reply, suggestContact, contactSubject } = extractContactToken(result.text);
      if (!reply) return { status: 502, body: { error: MESSAGES.empty } };
      const pricingMatrix = shouldIncludePricingMatrix(latest) ? buildPricingMatrix(parseEditableContent(input.contentJson)) : undefined;
      return { status: 200, body: { reply, suggestContact, ...(contactSubject ? { contactSubject } : {}), shortcut: false, model: result.model, costUsd: costUsd(result.model, result.usage), ...(pricingMatrix ? { pricingMatrix } : {}) } };
    } catch (err) {
      if (err instanceof ModelBusyError) return { status: 503, body: { error: MESSAGES.busy } };
      return { status: 502, body: { error: MESSAGES.unavailable } };
    } finally {
      testInFlight -= 1;
    }
  }

  return {
    testChat,
    handle(target: ChatTarget, input: { messages: unknown; visitorKey: string; meta?: ChatMeta }): Promise<ChatResult> {
      return engineFor(target)(input);
    },
  };
}

export type ChatService = ReturnType<typeof createChatService>;
