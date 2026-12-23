import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";

// vite can't resolve the node:sqlite builtin by itself, so hand it the real module through Node's own loader.
vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});

// Settings live in the hub's app_settings table; an in-memory stand-in is enough here.
const settings = new Map<string, string>();
vi.mock("../db", () => ({
  getRepository: () => ({
    getAppSetting: async (k: string) => settings.get(k) ?? null,
    setAppSetting: async (k: string, v: string) => void settings.set(k, v),
  }),
}));

import { runSqliteMigrations } from "../db/sqliteMigrate";
import { SqliteChatStore } from "./store";
import { SqliteChatAdminStore } from "./adminStore";
import { createChatAdminRouter, mayUseChatAdmin, type AdminUser } from "./adminRouter";

const CONTENT = { dataSheet: ["Phone 800-964-3095"], competitor: [], products: [], faqs: [{ q: "Blowers?", a: "Blowers beat fans." }] };
const CONVO_DEV = "11111111-1111-4111-8111-111111111111";
const CONVO_LIVE = "22222222-2222-4222-8222-222222222222";

let tmp: string;
let store: SqliteChatStore;
let admin: SqliteChatAdminStore;
let currentUser: AdminUser | null = { email: "darren@example.com", role: "admin", isFinalApprover: false };

function makeApp() {
  const app = express();
  app.use("/api/chat-admin", createChatAdminRouter({ store, admin, resolveUser: async () => currentUser }));
  return app;
}
const app = () => makeApp();
const asUser = (u: AdminUser | null) => {
  currentUser = u;
};
const exchange = (conversationId: string, target: string, userMessage: string) => ({
  conversationId,
  target,
  origin: "https://example.com",
  pageUrl: null,
  visitorHash: "h",
  model: "claude-haiku-5-5",
  userMessage,
  reply: "A reply.",
  suggestContact: false,
  usage: { inputTokens: 1000, outputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 0 },
  costUsd: 0.01,
});

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "chat-admin-"));
  const dbPath = path.join(tmp, "app.db");
  runSqliteMigrations(dbPath);
  store = new SqliteChatStore(dbPath);
  admin = new SqliteChatAdminStore(dbPath);
  await store.recordExchange(exchange(CONVO_DEV, "alpine-dev", "How big is the PRO 6-pair? 50% off?"));
  await store.recordExchange(exchange(CONVO_LIVE, "alpine-live", "Do you ship to Japan?"));
});
afterAll(() => {
  store.close();
  admin.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("who may use the chatbot screens", () => {
  it("allows an admin or a final approver and refuses everyone else", () => {
    expect(mayUseChatAdmin({ email: "a", role: "admin", isFinalApprover: false })).toBe(true);
    expect(mayUseChatAdmin({ email: "c", role: "member", isFinalApprover: true })).toBe(true);
    expect(mayUseChatAdmin({ email: "x", role: "member", isFinalApprover: false })).toBe(false);
    expect(mayUseChatAdmin(null)).toBe(false);
  });

  it("returns 403 to a regular member and to nobody signed in", async () => {
    asUser({ email: "x", role: "member", isFinalApprover: false });
    expect((await request(app()).get("/api/chat-admin/targets")).status).toBe(403);
    asUser(null);
    expect((await request(app()).get("/api/chat-admin/alpine-dev/overview")).status).toBe(403);
    asUser({ email: "cale@example.com", role: "member", isFinalApprover: true });
    expect((await request(app()).get("/api/chat-admin/targets")).status).toBe(200);
    asUser({ email: "darren@example.com", role: "admin", isFinalApprover: false });
  });
});

describe("one target at a time", () => {
  it("lists the four targets with their label and switch state, all off by default", async () => {
    const res = await request(app()).get("/api/chat-admin/targets");
    expect(res.body.targets.map((t: { label: string }) => t.label)).toEqual(["ALPINE LIVE", "ALPINE TEST ONLY", "COZY LIVE", "COZY TEST ONLY"]);
    expect(res.body.targets.every((t: { enabled: boolean }) => t.enabled === false)).toBe(true);
    expect(res.body.monthlyCapUsd).toBe(25);
  });

  it("returns 404 for a target that is not one of the four", async () => {
    expect((await request(app()).get("/api/chat-admin/alpine-staging/overview")).status).toBe(404);
  });

  it("shows a conversation only through its own target", async () => {
    expect((await request(app()).get(`/api/chat-admin/alpine-dev/conversations/${CONVO_DEV}`)).status).toBe(200);
    for (const other of ["alpine-live", "cozy-dev", "cozy-live"]) {
      expect((await request(app()).get(`/api/chat-admin/${other}/conversations/${CONVO_DEV}`)).status).toBe(404);
    }
    const live = await request(app()).get("/api/chat-admin/alpine-live/conversations");
    expect(live.body.rows.map((r: { id: string }) => r.id)).toEqual([CONVO_LIVE]);
    const dev = await request(app()).get("/api/chat-admin/alpine-dev/conversations");
    expect(dev.body.rows.map((r: { id: string }) => r.id)).toEqual([CONVO_DEV]);
    expect(dev.body.rows[0].firstQuestion).toContain("PRO 6-pair");
  });

  it("searches text literally, so 50% does not match everything", async () => {
    const hit = await request(app()).get("/api/chat-admin/alpine-dev/conversations").query({ search: "50%" });
    expect(hit.body.total).toBe(1);
    const miss = await request(app()).get("/api/chat-admin/alpine-dev/conversations").query({ search: "japan" });
    expect(miss.body.total).toBe(0);
    const all = await request(app()).get("/api/chat-admin/alpine-live/conversations").query({ search: "%" });
    expect(all.body.total).toBe(0);
  });

  it("flags a message only inside its own target, and the flagged filter finds it", async () => {
    const convo = await request(app()).get(`/api/chat-admin/alpine-dev/conversations/${CONVO_DEV}`);
    const reply = convo.body.messages.find((m: { role: string }) => m.role === "assistant");
    const wrongTarget = await request(app()).post(`/api/chat-admin/alpine-live/messages/${reply.id}/flag`).send({ flagged: true });
    expect(wrongTarget.status).toBe(404);
    const ok = await request(app()).post(`/api/chat-admin/alpine-dev/messages/${reply.id}/flag`).send({ flagged: true, note: "Wrong price" });
    expect(ok.status).toBe(200);
    const flagged = await request(app()).get("/api/chat-admin/alpine-dev/conversations").query({ flagged: "1" });
    expect(flagged.body.rows.map((r: { id: string }) => r.id)).toEqual([CONVO_DEV]);
    expect(flagged.body.rows[0].flaggedCount).toBe(1);
    const none = await request(app()).get("/api/chat-admin/alpine-live/conversations").query({ flagged: "1" });
    expect(none.body.total).toBe(0);
  });

  it("keeps dev chats out of live numbers", async () => {
    const live = await request(app()).get("/api/chat-admin/alpine-live/overview");
    expect(live.body.label).toBe("ALPINE LIVE");
    expect(live.body.last30Days.conversations).toBe(1);
    const dev = await request(app()).get("/api/chat-admin/alpine-dev/overview");
    expect(dev.body.last30Days.conversations).toBe(1);
    expect(dev.body.last30Days.flaggedCount).toBe(1);
    expect(dev.body.topQuestions[0].count).toBe(1);
    const cozy = await request(app()).get("/api/chat-admin/cozy-live/overview");
    expect(cozy.body.last30Days.conversations).toBe(0);
  });

  it("deletes a conversation only with the confirm text and only in its own target", async () => {
    const extra = "33333333-3333-4333-8333-333333333333";
    await store.recordExchange(exchange(extra, "alpine-dev", "Delete me"));
    expect((await request(app()).delete(`/api/chat-admin/alpine-dev/conversations/${extra}`).send({})).status).toBe(400);
    expect((await request(app()).delete(`/api/chat-admin/alpine-live/conversations/${extra}`).send({ confirmTarget: "ALPINE LIVE" })).status).toBe(404);
    expect((await request(app()).delete(`/api/chat-admin/alpine-dev/conversations/${extra}`).send({ confirmTarget: "alpine test only" })).status).toBe(200);
    expect((await request(app()).get(`/api/chat-admin/alpine-dev/conversations/${extra}`)).status).toBe(404);
  });
});

describe("answers: draft, publish, restore, copy", () => {
  it("refuses content that is not valid", async () => {
    const res = await request(app()).put("/api/chat-admin/alpine-dev/content/draft").send({ content: { dataSheet: "no" } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("INVALID_CONTENT");
  });

  it("saves a draft without changing what the bot says", async () => {
    const saved = await request(app()).put("/api/chat-admin/alpine-dev/content/draft").send({ content: CONTENT, note: "First try" });
    expect(saved.status).toBe(200);
    const content = await request(app()).get("/api/chat-admin/alpine-dev/content");
    expect(content.body.published).toBeNull();
    expect(content.body.draft.id).toBe(saved.body.id);
    expect(content.body.draft.note).toBe("First try");
    expect(await store.getPublishedContent("alpine-dev")).toBeNull();
  });

  it("publishes a draft on a test target without a confirm, and the bot then uses it", async () => {
    const draft = (await request(app()).get("/api/chat-admin/alpine-dev/content")).body.draft;
    const res = await request(app()).post("/api/chat-admin/alpine-dev/content/publish").send({ versionId: draft.id });
    expect(res.status).toBe(200);
    const live = await store.getPublishedContent("alpine-dev");
    expect(JSON.parse(live!.content).faqs[0].a).toBe("Blowers beat fans.");
  });

  it("needs the typed confirm to publish to a live target, and publishes only what was asked", async () => {
    const draft = (await request(app()).put("/api/chat-admin/alpine-live/content/draft").send({ content: CONTENT })).body;
    const noConfirm = await request(app()).post("/api/chat-admin/alpine-live/content/publish").send({ versionId: draft.id });
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.body.message).toContain("ALPINE LIVE");
    expect(await store.getPublishedContent("alpine-live")).toBeNull();
    const wrong = await request(app()).post("/api/chat-admin/alpine-live/content/publish").send({ versionId: draft.id, confirmTarget: "COZY LIVE" });
    expect(wrong.status).toBe(400);
    const ok = await request(app()).post("/api/chat-admin/alpine-live/content/publish").send({ versionId: draft.id, confirmTarget: "alpine live" });
    expect(ok.status).toBe(200);
    expect(await store.getPublishedContent("alpine-live")).not.toBeNull();
  });

  it("refuses a version that belongs to another target, and a published version as a draft", async () => {
    const devDraft = (await request(app()).put("/api/chat-admin/alpine-dev/content/draft").send({ content: CONTENT })).body;
    const crossed = await request(app()).post("/api/chat-admin/alpine-live/content/publish").send({ versionId: devDraft.id, confirmTarget: "ALPINE LIVE" });
    expect(crossed.status).toBe(404);
    const published = (await request(app()).get("/api/chat-admin/alpine-live/content")).body.published;
    const notDraft = await request(app()).post("/api/chat-admin/alpine-live/content/publish").send({ versionId: published.id, confirmTarget: "ALPINE LIVE" });
    expect(notDraft.status).toBe(400);
    expect(notDraft.body.error).toBe("NOT_A_DRAFT");
  });

  it("restores an older published version as a new published version", async () => {
    const first = (await request(app()).get("/api/chat-admin/alpine-live/content")).body.published;
    const newer = { ...CONTENT, faqs: [{ q: "Blowers?", a: "Changed answer." }] };
    const draft2 = (await request(app()).put("/api/chat-admin/alpine-live/content/draft").send({ content: newer })).body;
    await request(app()).post("/api/chat-admin/alpine-live/content/publish").send({ versionId: draft2.id, confirmTarget: "ALPINE LIVE" });
    expect(JSON.parse((await store.getPublishedContent("alpine-live"))!.content).faqs[0].a).toBe("Changed answer.");
    const restored = await request(app()).post("/api/chat-admin/alpine-live/content/restore").send({ versionId: first.id, confirmTarget: "ALPINE LIVE" });
    expect(restored.status).toBe(200);
    expect(JSON.parse((await store.getPublishedContent("alpine-live"))!.content).faqs[0].a).toBe("Blowers beat fans.");
    const versions = (await request(app()).get("/api/chat-admin/alpine-live/content")).body.versions;
    expect(versions.filter((v: { status: string }) => v.status === "published")).toHaveLength(3);
  });

  it("opens one version, but only through its own target", async () => {
    const published = (await request(app()).get("/api/chat-admin/alpine-live/content")).body.published;
    const own = await request(app()).get(`/api/chat-admin/alpine-live/content/versions/${published.id}`);
    expect(own.status).toBe(200);
    expect(JSON.parse(own.body.content).faqs[0].q).toBe("Blowers?");
    expect((await request(app()).get(`/api/chat-admin/cozy-live/content/versions/${published.id}`)).status).toBe(404);
  });

  it("copies the other store's published answers into a draft only", async () => {
    const same = await request(app()).post("/api/chat-admin/alpine-dev/content/copy-from").send({ fromTarget: "alpine-live" });
    expect(same.status).toBe(400);
    const copied = await request(app()).post("/api/chat-admin/cozy-dev/content/copy-from").send({ fromTarget: "alpine-live" });
    expect(copied.status).toBe(200);
    const cozy = (await request(app()).get("/api/chat-admin/cozy-dev/content")).body;
    expect(cozy.published).toBeNull();
    expect(cozy.draft.note).toContain("ALPINE LIVE");
    expect(await store.getPublishedContent("cozy-dev")).toBeNull();
    const empty = await request(app()).post("/api/chat-admin/cozy-live/content/copy-from").send({ fromTarget: "alpine-dev" });
    expect(empty.status).toBe(200);
    const nothing = await request(app()).post("/api/chat-admin/alpine-dev/content/copy-from").send({ fromTarget: "cozy-live" });
    expect(nothing.status).toBe(404);
  });
});

describe("importing a Replit knowledge file", () => {
  const KNOWLEDGE = {
    dataSheet: ["Phone: 800-340-1528 (or +1-916-933-6936 international)."],
    competitorData: ["Be neutral."],
    faqs: [{ q: "Blowers vs Fans", a: "Blowers move more air." }],
    products: [{ code: "PRO6", name: "PRO 6", price: 1949, category: "PRO Series", summary: "Six pair.", description: [], features: [], specs: "" }],
  };

  it("saves a draft only, fixes the old phone number and lists numbers to confirm", async () => {
    const before = (await request(app()).get("/api/chat-admin/cozy-dev/content")).body;
    const res = await request(app()).post("/api/chat-admin/cozy-dev/content/import-replit").send({ knowledge: KNOWLEDGE });
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ products: 1, faqs: 1, dataSheet: 1, competitor: 1 });
    expect(res.body.changes.join(" ")).toContain("800-964-3095");
    expect(res.body.phoneNumbersToConfirm).toEqual(["+1-916-933-6936"]);
    const after = (await request(app()).get("/api/chat-admin/cozy-dev/content")).body;
    expect(after.draft.id).toBe(res.body.id);
    expect(after.draft.content).toContain("800-964-3095");
    expect(after.draft.content).not.toContain("800-340-1528");
    expect(after.published).toEqual(before.published);
    const audit = (await request(app()).get("/api/chat-admin/cozy-dev/audit")).body.rows;
    expect(audit.some((a: { action: string }) => a.action === "import-draft")).toBe(true);
  });

  it("does not touch another target", async () => {
    const other = (await request(app()).get("/api/chat-admin/alpine-live/content")).body;
    expect(other.draft?.note ?? "").not.toContain("Replit");
  });

  it("refuses a file that is not a knowledge file, or is empty, and non-admins", async () => {
    expect((await request(app()).post("/api/chat-admin/cozy-dev/content/import-replit").send({})).status).toBe(400);
    expect((await request(app()).post("/api/chat-admin/cozy-dev/content/import-replit").send({ knowledge: [1, 2] })).status).toBe(400);
    expect((await request(app()).post("/api/chat-admin/cozy-dev/content/import-replit").send({ knowledge: { products: [{ nope: true }] } })).status).toBe(400);
    expect((await request(app()).post("/api/chat-admin/cozy-dev/content/import-replit").send({ knowledge: {} })).status).toBe(400);
    asUser({ email: "x@example.com", role: "user", isFinalApprover: false });
    try {
      expect((await request(app()).post("/api/chat-admin/cozy-dev/content/import-replit").send({ knowledge: KNOWLEDGE })).status).toBe(403);
    } finally {
      asUser({ email: "darren@example.com", role: "admin", isFinalApprover: false });
    }
  });
});

describe("settings, spend cap and the audit trail", () => {
  it("changes the switch and retention only with the typed confirm, and records who did it", async () => {
    const refused = await request(app()).put("/api/chat-admin/alpine-live/settings").send({ enabled: true });
    expect(refused.status).toBe(400);
    expect(settings.get("chat_enabled:alpine-live")).toBeUndefined();
    const ok = await request(app()).put("/api/chat-admin/alpine-live/settings").send({ enabled: true, retentionDays: 60, confirmTarget: "ALPINE LIVE" });
    expect(ok.status).toBe(200);
    expect(ok.body.enabled).toBe(true);
    expect(ok.body.retentionDays).toBe(60);
    expect(settings.get("chat_enabled:alpine-live")).toBe("on");
    expect(settings.get("chat_enabled:alpine-dev")).toBeUndefined();
    const audit = (await request(app()).get("/api/chat-admin/alpine-live/audit")).body.rows;
    const actions = audit.map((a: { action: string; actor: string }) => `${a.action}:${a.actor}`);
    expect(actions).toContain("settings:darren@example.com");
    expect(audit.some((a: { detail: string }) => a.detail.includes("ON"))).toBe(true);
    expect(audit.some((a: { detail: string }) => a.detail.includes("90 to 60"))).toBe(true);
  });

  it("rejects a retention outside 1 to 365 days", async () => {
    const res = await request(app()).put("/api/chat-admin/alpine-dev/settings").send({ retentionDays: 999, confirmTarget: "ALPINE TEST ONLY" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("INVALID_VALUE");
  });

  it("changes the monthly cap only with its confirm text", async () => {
    expect((await request(app()).put("/api/chat-admin/monthly-cap").send({ usd: 50 })).status).toBe(400);
    expect((await request(app()).put("/api/chat-admin/monthly-cap").send({ usd: -5, confirm: "monthly cap" })).status).toBe(400);
    const ok = await request(app()).put("/api/chat-admin/monthly-cap").send({ usd: 50, confirm: "monthly cap" });
    expect(ok.body.monthlyCapUsd).toBe(50);
    expect((await request(app()).get("/api/chat-admin/targets")).body.monthlyCapUsd).toBe(50);
  });

  it("shows each target's own audit trail only", async () => {
    const live = (await request(app()).get("/api/chat-admin/alpine-live/audit")).body.rows;
    const cozyLive = (await request(app()).get("/api/chat-admin/cozy-live/audit")).body.rows;
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((r: { detail: string }) => !r.detail.includes("Copied the published answers of ALPINE DEV"))).toBe(true);
    expect(cozyLive.map((r: { action: string }) => r.action)).toEqual(["copy-from"]);
  });

  it("the test box tries the draft (or the published answers) for one target and refuses when there is nothing to try", async () => {
    const calls: Array<{ target: string; contentJson: string; key: string }> = [];
    // A stand-in for the two lookups the test box uses, so this test does not depend on what earlier tests saved.
    const versions: Record<string, { draft?: string; published?: string }> = {
      "alpine-dev": { draft: JSON.stringify({ ...CONTENT, dataSheet: ["TEST-BOX-DRAFT"] }), published: JSON.stringify(CONTENT) },
      "cozy-dev": {},
    };
    const row = (id: string, content: string, status: string) => ({ id, status, content, note: null, createdBy: "x", createdAt: "2026-12-22T00:00:00.000Z" });
    const stubAdmin = {
      latestDraft: async (t: string) => (versions[t]?.draft ? row(`d-${t}`, versions[t]!.draft!, "draft") : null),
      latestPublished: async (t: string) => (versions[t]?.published ? row(`p-${t}`, versions[t]!.published!, "published") : null),
    } as unknown as typeof admin;
    const a = express();
    a.use(
      "/api/chat-admin",
      createChatAdminRouter({
        store,
        admin: stubAdmin,
        resolveUser: async () => currentUser,
        testChat: async (target, input) => {
          calls.push({ target, contentJson: input.contentJson, key: input.key });
          return { status: 200, body: { reply: "Test answer." } };
        },
      }),
    );
    const body = { messages: [{ role: "user", content: "hi" }] };
    // nothing saved for cozy-dev: refused, and the model is never reached
    const none = await request(a).post("/api/chat-admin/cozy-dev/test-chat").send(body);
    expect(none.status).toBe(409);
    expect(none.body.error).toBe("NO_VERSION");
    expect((await request(a).post("/api/chat-admin/cozy-dev/test-chat").send({ ...body, source: "published" })).status).toBe(409);
    expect(calls).toHaveLength(0);

    // the draft is used by default, for exactly the target in the URL
    const ok = await request(a).post("/api/chat-admin/alpine-dev/test-chat").send(body);
    expect(ok.status).toBe(200);
    expect(ok.body.reply).toBe("Test answer.");
    expect(ok.body.tested).toMatchObject({ source: "draft", versionId: "d-alpine-dev" });
    expect(calls[0]).toMatchObject({ target: "alpine-dev", key: "darren@example.com" });
    expect(calls[0]?.contentJson).toContain("TEST-BOX-DRAFT");
    // or the published answers when asked
    const pub = await request(a).post("/api/chat-admin/alpine-dev/test-chat").send({ ...body, source: "published" });
    expect(pub.body.tested.source).toBe("published");
    expect(calls[1]?.contentJson).not.toContain("TEST-BOX-DRAFT");
    // a target never borrows another target's draft
    expect((await request(a).post("/api/chat-admin/alpine-live/test-chat").send(body)).status).toBe(409);
    // only Cale and Darren
    asUser({ email: "x@example.com", role: "user", isFinalApprover: false });
    expect((await request(a).post("/api/chat-admin/alpine-dev/test-chat").send(body)).status).toBe(403);
    asUser({ email: "darren@example.com", role: "admin", isFinalApprover: false });
  });

  it("the test box is off when chat could not start", async () => {
    const res = await request(app()).post("/api/chat-admin/alpine-dev/test-chat").send({ messages: [{ role: "user", content: "hi" }] });
    expect([409, 503]).toContain(res.status);
  });
});
