import { describe, it, expect, vi } from "vitest";

// The service imports the settings module, which imports the hub database layer; these tests never touch a database.
const settings = new Map<string, string>();
vi.mock("../db", () => ({ getRepository: () => ({ getAppSetting: async (k: string) => settings.get(k) ?? null, setAppSetting: async (k: string, v: string) => { settings.set(k, v); } }) }));

import { createChatService } from "./service";
import { DEFAULT_STYLES } from "./style";
import type { ChatStore, ExchangeInput } from "./store";
import type { ChatModel } from "./model";

const content = JSON.stringify({
  dataSheet: ["Made in the USA."],
  competitor: ["Prices change."],
  products: [{ code: "pro6", name: "PRO 6-Pair", category: "PRO Series", price: 1949, summary: "Six pairs." }],
  faqs: [{ q: "Blowers?", a: "Yes." }],
});

function fakeStore(published: Record<string, string> = { "alpine-dev": content }, spent = 0) {
  const saved: ExchangeInput[] = [];
  const store: ChatStore = {
    recordExchange: async (i) => { saved.push(i); },
    getPublishedContent: async (t) => (published[t] ? { id: `v-${t}`, content: published[t] } : null),
    saveContentVersion: async () => "id",
    spendSince: async () => spent,
    purgeOlderThan: async () => 0,
    setFeedback: async () => true,
    audit: async () => undefined,
  };
  return { store, saved };
}
const usage = { inputTokens: 100, outputTokens: 20, cacheWriteTokens: 0, cacheReadTokens: 30000 };
const fakeModel = (systems: string[] = []): ChatModel => ({
  name: "fake",
  complete: async ({ system }) => {
    systems.push(system);
    return { text: "The PRO 6-Pair is $1,949.", model: "claude-haiku-5-5", usage, refused: false };
  },
});
const meta = { conversationId: "11111111-1111-4111-8111-111111111111", origin: "https://dev.alpinedryers.com", pageUrl: null, visitorHash: "h" };
const ask = { messages: [{ role: "user", content: "price of the PRO 6?" }], visitorKey: "v", meta };

describe("chat service", () => {
  it("answers and saves the exchange once the target is on and has published content", async () => {
    const { store, saved } = fakeStore();
    const systems: string[] = [];
    const service = createChatService({ store, model: fakeModel(systems), isEnabled: async () => true, monthlyCapUsd: async () => 25 });
    const result = await service.handle("alpine-dev", ask);
    expect(result.status).toBe(200);
    expect(systems[0]).toContain("friendly product assistant for ALPINE DRYERS");
    expect(systems[0]).toContain("Your name is Quinn, and you are an AI assistant, not a person");
    expect(systems[0]).toContain("Never claim to be human");
    expect(systems[0]).toContain("800-964-3095");
    expect(systems[0]).toContain("### PRO 6-Pair");
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ target: "alpine-dev", userMessage: "price of the PRO 6?", reply: "The PRO 6-Pair is $1,949." });
    expect(saved[0]?.costUsd).toBeGreaterThan(0);
  });

  it("stays off by default, with no AI key, with no published content, or for a store with no rules yet", async () => {
    const { store } = fakeStore();
    const off = createChatService({ store, model: fakeModel(), isEnabled: async () => false });
    expect((await off.handle("alpine-dev", ask)).status).toBe(503);
    const noKey = createChatService({ store, model: null, isEnabled: async () => true });
    expect((await noKey.handle("alpine-dev", ask)).status).toBe(503);
    const noContent = createChatService({ store, model: fakeModel(), isEnabled: async () => true });
    expect((await noContent.handle("alpine-live", ask)).status).toBe(503);
    const { store: cozyStore } = fakeStore({ "cozy-dev": content });
    const cozy = createChatService({ store: cozyStore, model: fakeModel(), isEnabled: async () => true });
    expect((await cozy.handle("cozy-dev", ask)).status).toBe(503);
  });

  it("keeps answering at the monthly cap, emailing once, and stops only at the hard stop (cap plus extra room)", async () => {
    settings.clear();
    const alerts: { level: string; spendUsd: number }[] = [];
    const sendCapAlert = async (i: { level: string; spendUsd: number }) => { alerts.push(i); };
    const base = { model: fakeModel(), isEnabled: async () => true, monthlyCapUsd: async () => 25, capBufferUsd: async () => 10, sendCapAlert };
    const atCap = createChatService({ store: fakeStore(undefined, 25.01).store, ...base });
    expect((await atCap.handle("alpine-dev", ask)).status).toBe(200);
    expect((await atCap.handle("alpine-dev", ask)).status).toBe(200);
    expect(alerts.map((a) => a.level)).toEqual(["cap"]); // one email for the cap, not one per chat
    const atStop = createChatService({ store: fakeStore(undefined, 35).store, ...base });
    expect((await atStop.handle("alpine-dev", ask)).status).toBe(503);
    expect((await atStop.handle("alpine-dev", ask)).status).toBe(503);
    expect(alerts.map((a) => a.level)).toEqual(["cap", "hard"]);
    const underCap = createChatService({ store: fakeStore(undefined, 5).store, ...base });
    settings.clear();
    alerts.length = 0;
    expect((await underCap.handle("alpine-dev", ask)).status).toBe(200);
    expect(alerts).toHaveLength(0);
  });

  it("fills the bot's name into the locked rules from the Appearance name", async () => {
    settings.clear();
    settings.set("chat_style:alpine-dev", JSON.stringify({ ...DEFAULT_STYLES.alpine, assistantName: "Zed" }));
    const { store } = fakeStore();
    const systems: string[] = [];
    const service = createChatService({ store, model: fakeModel(systems), isEnabled: async () => true, monthlyCapUsd: async () => 25 });
    await service.handle("alpine-dev", ask);
    expect(systems[0]).not.toContain("{{assistant_name}}");
    expect(systems[0]).toContain("Your name is Zed, and you are an AI assistant, not a person");
    settings.clear();
  });

  it("reuses the built prompt until the published content changes", async () => {
    const systems: string[] = [];
    const { store } = fakeStore();
    const service = createChatService({ store, model: fakeModel(systems), isEnabled: async () => true, monthlyCapUsd: async () => 25 });
    await service.handle("alpine-dev", ask);
    await service.handle("alpine-dev", { ...ask, visitorKey: "other" });
    expect(systems[1]).toBe(systems[0]);
  });
});

describe("chat service test box", () => {
  const draft = JSON.stringify({ dataSheet: ["DRAFT-ONLY-LINE"], competitor: [], products: [], faqs: [] });
  const msgs = [{ role: "user", content: "price of the PRO 6?" }];

  it("answers from the content it is given, works while the target is off, and saves nothing", async () => {
    const { store, saved } = fakeStore();
    const systems: string[] = [];
    const service = createChatService({ store, model: fakeModel(systems), isEnabled: async () => false, monthlyCapUsd: async () => 25 });
    const result = await service.testChat("alpine-dev", { contentJson: draft, messages: msgs, key: "cale@example.com" });
    expect(result.status).toBe(200);
    expect(result.body.reply).toBe("The PRO 6-Pair is $1,949.");
    expect(result.body.costUsd).toBeGreaterThan(0);
    expect(systems[0]).toContain("DRAFT-ONLY-LINE");
    expect(systems[0]).toContain("800-964-3095");
    expect(saved).toHaveLength(0);
  });

  it("refuses without an AI key, for a store with no rules, on bad input, over the cap, and over the per-person limit", async () => {
    const { store } = fakeStore();
    const noKey = createChatService({ store, model: null, monthlyCapUsd: async () => 25 });
    expect((await noKey.testChat("alpine-dev", { contentJson: draft, messages: msgs, key: "a" })).status).toBe(503);
    const service = createChatService({ store, model: fakeModel(), monthlyCapUsd: async () => 25 });
    expect((await service.testChat("cozy-dev", { contentJson: draft, messages: msgs, key: "a" })).status).toBe(409);
    expect((await service.testChat("alpine-dev", { contentJson: draft, messages: [], key: "a" })).status).toBe(400);
    expect((await service.testChat("alpine-dev", { contentJson: "not json", messages: msgs, key: "a" })).status).toBe(400);
    const { store: spent } = fakeStore(undefined, 25.5);
    const capped = createChatService({ store: spent, model: fakeModel(), monthlyCapUsd: async () => 25, capBufferUsd: async () => 0, sendCapAlert: async () => undefined });
    expect((await capped.testChat("alpine-dev", { contentJson: draft, messages: msgs, key: "a" })).status).toBe(503);
    let last = 200;
    for (let i = 0; i < 21; i += 1) last = (await service.testChat("alpine-dev", { contentJson: draft, messages: msgs, key: "busy-person" })).status;
    expect(last).toBe(429);
  });

  it("uses the fixed airflow answer without calling the model", async () => {
    const { store } = fakeStore();
    const systems: string[] = [];
    const service = createChatService({ store, model: fakeModel(systems), monthlyCapUsd: async () => 25 });
    const result = await service.testChat("alpine-dev", { contentJson: draft, messages: [{ role: "user", content: "how does airflow work?" }], key: "a" });
    expect(result.body.shortcut).toBe(true);
    expect(systems).toHaveLength(0);
  });
});


describe("chat service test box: choosing a model", () => {
  const draft = JSON.stringify({ dataSheet: ["Made in the USA."], competitor: [], products: [], faqs: [] });
  const msgs = [{ role: "user", content: "price of the PRO 6?" }];
  const named = (name: string, text: string): ChatModel => ({
    name,
    complete: async () => ({ text, model: name, usage, refused: false }),
  });

  it("uses the model it is asked for, and refuses a model that is not allowed", async () => {
    const { store } = fakeStore();
    const allowed = new Map([["claude-sonnet-5-5", named("claude-sonnet-5-5", "From Sonnet.")]]);
    const service = createChatService({ store, model: named("claude-haiku-5-5", "From Haiku."), modelFor: (n) => allowed.get(n) ?? null, monthlyCapUsd: async () => 25 });
    const base = await service.testChat("alpine-dev", { contentJson: draft, messages: msgs, key: "a" });
    expect(base.body.reply).toBe("From Haiku.");
    const sonnet = await service.testChat("alpine-dev", { contentJson: draft, messages: msgs, key: "a", modelName: "claude-sonnet-5-5" });
    expect(sonnet.status).toBe(200);
    expect(sonnet.body.reply).toBe("From Sonnet.");
    expect(sonnet.body.model).toBe("claude-sonnet-5-5");
    const other = await service.testChat("alpine-dev", { contentJson: draft, messages: msgs, key: "a", modelName: "gpt-something" });
    expect(other.status).toBe(400);
  });

  it("refuses a chosen model when the server has no way to build one", async () => {
    const { store } = fakeStore();
    const service = createChatService({ store, model: named("claude-haiku-5-5", "From Haiku."), monthlyCapUsd: async () => 25 });
    expect((await service.testChat("alpine-dev", { contentJson: draft, messages: msgs, key: "a", modelName: "claude-sonnet-5-5" })).status).toBe(400);
  });
});
