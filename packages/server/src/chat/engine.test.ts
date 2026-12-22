import { describe, it, expect } from "vitest";
import { createChatEngine, MESSAGES, type ChatRecord } from "./engine";
import { DailyCap, WindowLimiter, hashVisitor } from "./limits";
import { ModelBusyError, ModelUnavailableError, type ChatModel, type ModelReply } from "./model";
import { costUsd } from "./pricing";
import { validateMessages } from "./validation";

const usage = { inputTokens: 1500, outputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 30000 };
const okReply = (text: string): ModelReply => ({ text, model: "claude-haiku-5-5", usage, refused: false });

function makeEngine(over: { complete?: ChatModel["complete"]; enabled?: boolean; perVisitor?: number; daily?: number; airflowReply?: string; spendAllowed?: () => boolean; maxConcurrent?: number } = {}) {
  const records: ChatRecord[] = [];
  const calls: { system: string }[] = [];
  const model: ChatModel = {
    name: "fake",
    complete: over.complete ?? (async (args) => {
      calls.push({ system: args.system });
      return okReply("The PRO 6-Pair is $1,949.");
    }),
  };
  const handle = createChatEngine({
    model,
    systemPrompt: () => "SYSTEM",
    isEnabled: () => over.enabled ?? true,
    perVisitor: new WindowLimiter(over.perVisitor ?? 10, 60_000),
    dailyCap: new DailyCap(over.daily ?? 1000),
    airflowReply: over.airflowReply,
    spendAllowed: over.spendAllowed,
    maxConcurrent: over.maxConcurrent,
    record: (r) => {
      records.push(r);
    },
    target: "alpine-dev",
  });
  return { handle, records, calls };
}
const ask = (text: string) => [{ role: "user", content: text }];

describe("validateMessages", () => {
  it("accepts a normal conversation", () => {
    expect(validateMessages([{ role: "user", content: "hi" }]).ok).toBe(true);
  });
  it("rejects bad input with the visitor-facing messages", () => {
    expect(validateMessages(undefined)).toEqual({ ok: false, error: "messages array is required" });
    expect(validateMessages([])).toEqual({ ok: false, error: "messages array is required" });
    expect(validateMessages([{ role: "system", content: "x" }])).toEqual({ ok: false, error: "each message needs a role (user/assistant) and content" });
    expect(validateMessages([{ role: "user", content: "   " }])).toEqual({ ok: false, error: "each message needs a role (user/assistant) and content" });
    expect(validateMessages([{ role: "user", content: "x".repeat(1001) }])).toEqual({ ok: false, error: "messages must be under 1000 characters" });
    expect(validateMessages([{ role: "user", content: "a" }, { role: "assistant", content: "b" }])).toEqual({ ok: false, error: "last message must be from the user" });
    const many = Array.from({ length: 17 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x" }));
    expect(validateMessages(many)).toEqual({ ok: false, error: "conversation too long (max 16 messages)" });
  });
});

describe("chat engine", () => {
  it("answers, records the cost, and strips the handoff token", async () => {
    const { handle, records } = makeEngine({ complete: async () => okReply("Our team can help.\n[CONTACT_FORM]") });
    const result = await handle({ messages: ask("custom quote?"), visitorKey: "v1" });
    expect(result).toEqual({ status: 200, body: { reply: "Our team can help.", suggestContact: true } });
    expect(records).toHaveLength(1);
    expect(records[0]?.costUsd).toBeCloseTo(costUsd("claude-haiku-5-5", usage) ?? -1);
  });

  it("returns 400 for bad input without calling the model", async () => {
    const { handle, calls } = makeEngine();
    expect((await handle({ messages: [], visitorKey: "v1" })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("refuses everything while the target is switched off", async () => {
    const { handle, calls } = makeEngine({ enabled: false });
    const result = await handle({ messages: ask("hi"), visitorKey: "v1" });
    expect(result.status).toBe(503);
    expect(result.body.error).toBe(MESSAGES.off);
    expect(calls).toHaveLength(0);
  });

  it("limits each visitor but not other visitors", async () => {
    const { handle } = makeEngine({ perVisitor: 2 });
    expect((await handle({ messages: ask("a"), visitorKey: "v1" })).status).toBe(200);
    expect((await handle({ messages: ask("b"), visitorKey: "v1" })).status).toBe(200);
    expect((await handle({ messages: ask("c"), visitorKey: "v1" })).status).toBe(429);
    expect((await handle({ messages: ask("d"), visitorKey: "v2" })).status).toBe(200);
  });

  it("stops at the daily cap", async () => {
    const { handle } = makeEngine({ daily: 1 });
    expect((await handle({ messages: ask("a"), visitorKey: "v1" })).status).toBe(200);
    const second = await handle({ messages: ask("b"), visitorKey: "v2" });
    expect(second.status).toBe(429);
    expect(second.body.error).toBe(MESSAGES.dailyLimit);
  });

  it("stops when the monthly spend cap is reached", async () => {
    const { handle, calls } = makeEngine({ spendAllowed: () => false });
    expect((await handle({ messages: ask("a"), visitorKey: "v1" })).status).toBe(503);
    expect(calls).toHaveLength(0);
  });

  it("answers general airflow questions without calling the model", async () => {
    const { handle, calls, records } = makeEngine({ airflowReply: "Airflow carries moisture out." });
    const result = await handle({ messages: ask("how does airflow work?"), visitorKey: "v1" });
    expect(result.body.reply).toBe("Airflow carries moisture out.");
    expect(calls).toHaveLength(0);
    expect(records[0]?.shortcut).toBe(true);
  });

  it("maps model trouble to a polite message", async () => {
    const busy = makeEngine({ complete: async () => { throw new ModelBusyError("429"); } });
    expect((await busy.handle({ messages: ask("a"), visitorKey: "v1" })).body.error).toBe(MESSAGES.busy);
    const down = makeEngine({ complete: async () => { throw new ModelUnavailableError("500"); } });
    const result = await down.handle({ messages: ask("a"), visitorKey: "v1" });
    expect(result).toEqual({ status: 502, body: { error: MESSAGES.unavailable } });
  });

  it("treats a model refusal or an empty reply as unavailable", async () => {
    const refused = makeEngine({ complete: async () => ({ ...okReply(""), refused: true }) });
    expect((await refused.handle({ messages: ask("a"), visitorKey: "v1" })).body.error).toBe(MESSAGES.unavailable);
    const empty = makeEngine({ complete: async () => okReply("  ") });
    expect((await empty.handle({ messages: ask("a"), visitorKey: "v1" })).body.error).toBe(MESSAGES.empty);
  });

  it("answers the visitor even when saving the transcript fails", async () => {
    const handle = createChatEngine({
      model: { name: "fake", complete: async () => okReply("Fine.") },
      systemPrompt: () => "S",
      isEnabled: () => true,
      perVisitor: new WindowLimiter(10, 60_000),
      dailyCap: new DailyCap(100),
      record: () => { throw new Error("db down"); },
      target: "alpine-dev",
    });
    expect((await handle({ messages: ask("a"), visitorKey: "v1" })).status).toBe(200);
  });

  it("busy when too many chats are already running", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const { handle } = makeEngine({ maxConcurrent: 1, complete: async () => { await gate; return okReply("ok"); } });
    const first = handle({ messages: ask("a"), visitorKey: "v1" });
    await new Promise((r) => setTimeout(r, 5));
    expect((await handle({ messages: ask("b"), visitorKey: "v2" })).status).toBe(503);
    release();
    expect((await first).status).toBe(200);
  });
});

describe("limits and pricing", () => {
  it("forgets a visitor after the window passes", () => {
    let t = 0;
    const limiter = new WindowLimiter(1, 1000, () => t);
    expect(limiter.allow("a")).toBe(true);
    expect(limiter.allow("a")).toBe(false);
    t = 1500;
    expect(limiter.allow("a")).toBe(true);
  });

  it("starts a new count each UTC day", () => {
    let t = Date.UTC(2026, 11, 22, 12);
    const cap = new DailyCap(1, () => t);
    expect(cap.allow("x")).toBe(true);
    expect(cap.allow("x")).toBe(false);
    t = Date.UTC(2026, 11, 23, 1);
    expect(cap.allow("x")).toBe(true);
  });

  it("hashes a visitor without keeping the address", () => {
    const h = hashVisitor("203.0.113.9", "salt");
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(h).not.toContain("203");
    expect(hashVisitor("203.0.113.9", "salt")).toBe(h);
    expect(hashVisitor("203.0.113.10", "salt")).not.toBe(h);
  });

  it("prices a Haiku 5.5 call from the published rates and returns null for an unknown model", () => {
    // 1,500 in x $0.10 + 100 out x $0.50 + 30,000 cache read x $0.01, per million
    expect(costUsd("claude-haiku-5-5", usage)).toBeCloseTo((1500 * 0.1 + 100 * 0.5 + 30000 * 0.01) / 1e6, 10);
    expect(costUsd("some-other-model", usage)).toBeNull();
  });
});
