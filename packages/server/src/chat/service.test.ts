import { describe, it, expect, vi } from "vitest";

// The service imports the settings module, which imports the hub database layer; these tests never touch a database.
vi.mock("../db", () => ({ getRepository: () => ({ getAppSetting: async () => null, setAppSetting: async () => undefined }) }));

import { createChatService } from "./service";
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

  it("stops answering once the monthly spend cap is reached", async () => {
    const { store } = fakeStore(undefined, 25.01);
    const service = createChatService({ store, model: fakeModel(), isEnabled: async () => true, monthlyCapUsd: async () => 25 });
    expect((await service.handle("alpine-dev", ask)).status).toBe(503);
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
