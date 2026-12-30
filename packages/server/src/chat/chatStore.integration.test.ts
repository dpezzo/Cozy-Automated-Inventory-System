import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// vite can't resolve the node:sqlite builtin by itself, so hand it the real module through Node's own loader.
vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});

import { runSqliteMigrations } from "../db/sqliteMigrate";
import { SqliteChatStore } from "./store";
import { purgeExpiredChats } from "./purge";

let tmp: string;
let store: SqliteChatStore;
const usage = { inputTokens: 1000, outputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 30000 };
const exchange = (over: Partial<Parameters<SqliteChatStore["recordExchange"]>[0]> = {}) => ({
  conversationId: "11111111-1111-4111-8111-111111111111",
  target: "alpine-dev",
  origin: "https://dev.alpinedryers.com",
  pageUrl: "https://dev.alpinedryers.com/products",
  visitorHash: "abc123",
  model: "claude-haiku-5-5",
  userMessage: "How big is the PRO 6-pair?",
  reply: "It is 18 inches wide.",
  suggestContact: false,
  usage,
  costUsd: 0.0006,
  ...over,
});
const raw = () => (store as unknown as { db: { prepare(q: string): { all(...a: unknown[]): Record<string, unknown>[]; get(...a: unknown[]): Record<string, unknown>; run(...a: unknown[]): void } } }).db;

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "chat-store-"));
  const dbPath = path.join(tmp, "app.db");
  runSqliteMigrations(dbPath);
  store = new SqliteChatStore(dbPath);
});
afterAll(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("SqliteChatStore", () => {
  it("saves a conversation and adds to it on the next message", async () => {
    await store.recordExchange(exchange());
    await store.recordExchange(exchange({ userMessage: "And the price?", reply: "It is $1,949.", suggestContact: true, costUsd: 0.0004 }));
    const convo = raw().prepare("SELECT * FROM chat_conversations WHERE id = ?").get("11111111-1111-4111-8111-111111111111");
    expect(convo.message_count).toBe(4);
    expect(convo.target).toBe("alpine-dev");
    expect(convo.cost_usd).toBeCloseTo(0.001);
    expect(convo.ended_in_contact).toBe(1);
    expect(convo.input_tokens).toBe(2 * 31000);
    const msgs = raw().prepare("SELECT role, content FROM chat_messages WHERE conversation_id = ? ORDER BY created_at, rowid").all("11111111-1111-4111-8111-111111111111");
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
  });

  it("never writes into a conversation that belongs to another target", async () => {
    await store.recordExchange(exchange({ target: "alpine-live", userMessage: "sneaky", reply: "no" }));
    const count = raw().prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE content = 'sneaky'").get();
    expect(count.n).toBe(0);
  });

  it("returns the newest published content for a target only", async () => {
    expect(await store.getPublishedContent("alpine-dev")).toBeNull();
    await store.saveContentVersion({ target: "alpine-dev", status: "draft", content: '{"d":1}', createdBy: "darren" });
    expect(await store.getPublishedContent("alpine-dev")).toBeNull();
    await store.saveContentVersion({ target: "alpine-dev", status: "published", content: '{"v":1}', createdBy: "darren" });
    const second = await store.saveContentVersion({ target: "alpine-dev", status: "published", content: '{"v":2}', createdBy: "cale" });
    const got = await store.getPublishedContent("alpine-dev");
    expect(got?.id).toBe(second);
    expect(got?.content).toBe('{"v":2}');
    expect(await store.getPublishedContent("alpine-live")).toBeNull();
  });

  it("adds up spend since a date", async () => {
    expect(await store.spendSince("2000-01-01T00:00:00.000Z")).toBeCloseTo(0.001);
    expect(await store.spendSince("2999-01-01T00:00:00.000Z")).toBe(0);
  });

  it("purges by target and age, removes the messages, and logs it", async () => {
    await store.recordExchange(exchange({ conversationId: "22222222-2222-4222-8222-222222222222", target: "cozy-dev" }));
    await store.recordExchange(exchange({ conversationId: "33333333-3333-4333-8333-333333333333", target: "cozy-live" }));
    const old = new Date(Date.now() - 20 * 86400000).toISOString();
    raw().prepare("UPDATE chat_conversations SET last_message_at = ? WHERE id IN (?, ?)").run(old, "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333");
    const deleted = await purgeExpiredChats(store, Date.now(), async (t) => (t.endsWith("-dev") ? 14 : 90));
    expect(deleted["cozy-dev"]).toBe(1); // 20 days old, dev keeps 14
    expect(deleted["cozy-live"]).toBe(0); // 20 days old, live keeps 90
    expect(raw().prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ?").get("22222222-2222-4222-8222-222222222222").n).toBe(0);
    expect(raw().prepare("SELECT COUNT(*) AS n FROM chat_conversations WHERE id = ?").get("33333333-3333-4333-8333-333333333333").n).toBe(1);
    const audit = raw().prepare("SELECT action, target FROM chat_audit").all();
    expect(audit).toEqual([{ action: "purge", target: "cozy-dev" }]);
  });

  it("saves a thumbs up or down on the Nth reply, only inside the right target", async () => {
    const id = "44444444-4444-4444-8444-444444444444";
    await store.recordExchange(exchange({ conversationId: id, userMessage: "first", reply: "one" }));
    await store.recordExchange(exchange({ conversationId: id, userMessage: "second", reply: "two" }));
    expect(await store.setFeedback("alpine-dev", id, 2, "down")).toBe(true);
    expect(await store.setFeedback("alpine-dev", id, 1, "up")).toBe(true);
    const rows = raw().prepare("SELECT content, feedback FROM chat_messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY created_at, rowid").all(id);
    expect(rows.map((r) => [r.content, r.feedback])).toEqual([["one", "up"], ["two", "down"]]);
    // another target's conversation is never touched, and a reply that does not exist is reported
    expect(await store.setFeedback("alpine-live", id, 1, "down")).toBe(false);
    expect(await store.setFeedback("alpine-dev", id, 3, "down")).toBe(false);
    expect(await store.setFeedback("alpine-dev", "99999999-9999-4999-8999-999999999999", 1, "down")).toBe(false);
    const userRows = raw().prepare("SELECT feedback FROM chat_messages WHERE conversation_id = ? AND role = 'user'").all(id);
    expect(userRows.every((r) => r.feedback === null)).toBe(true);
  });
});

describe("chat location (SQLite)", () => {
  it("saves country, region and city for a new conversation, leaves them empty when unknown, and keeps the first value", async () => {
    await store.recordExchange(exchange({ conversationId: "22222222-2222-4222-8222-222222222222", location: { country: "US", region: "Ohio", city: "Akron" } }));
    await store.recordExchange(exchange({ conversationId: "22222222-2222-4222-8222-222222222222", location: { country: "CA", region: "Ontario", city: "Toronto" } }));
    await store.recordExchange(exchange({ conversationId: "33333333-3333-4333-8333-333333333333", location: null }));
    const a = raw().prepare("SELECT country, region, city FROM chat_conversations WHERE id = ?").get("22222222-2222-4222-8222-222222222222");
    expect(a).toMatchObject({ country: "US", region: "Ohio", city: "Akron" });
    const b = raw().prepare("SELECT country, region, city FROM chat_conversations WHERE id = ?").get("33333333-3333-4333-8333-333333333333");
    expect(b).toMatchObject({ country: null, region: null, city: null });
  });
});

describe("visitor name (SQLite)", () => {
  it("saves a name typed at the start, adds one typed later, and leaves it empty when never given", async () => {
    const early = "44444444-4444-4444-8444-444444444444";
    const late = "55555555-5555-4555-8555-555555555555";
    const none = "66666666-6666-4666-8666-666666666666";
    await store.recordExchange(exchange({ conversationId: early, visitorName: "Dana" }));
    await store.recordExchange(exchange({ conversationId: late }));
    await store.recordExchange(exchange({ conversationId: late, visitorName: "Sam" }));
    await store.recordExchange(exchange({ conversationId: none }));
    const name = (id: string) => (raw().prepare("SELECT visitor_name AS n FROM chat_conversations WHERE id = ?").get(id) as { n: string | null }).n;
    expect(name(early)).toBe("Dana");
    expect(name(late)).toBe("Sam");
    expect(name(none)).toBeNull();
  });

  it("saves the visitor's IP address once, with the chat, and reads it back in the admin list", async () => {
    const withIp = "77777777-7777-4777-8777-777777777777";
    const without = "88888888-8888-4888-8888-888888888888";
    await store.recordExchange(exchange({ conversationId: withIp, ip: "203.0.113.9" }));
    await store.recordExchange(exchange({ conversationId: withIp, ip: "198.51.100.1" })); // later messages never change it
    await store.recordExchange(exchange({ conversationId: without }));
    const ip = (id: string) => (raw().prepare("SELECT ip_address AS ip FROM chat_conversations WHERE id = ?").get(id) as { ip: string | null }).ip;
    expect(ip(withIp)).toBe("203.0.113.9");
    expect(ip(without)).toBeNull();
  });
});

