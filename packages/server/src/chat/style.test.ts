import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";

vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});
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
import { createChatAdminRouter } from "./adminRouter";
import { createChatRouter } from "./router";
import { contrastProblems, contrastRatio, DEFAULT_STYLES, FONT_STACKS, getStyle, styleSchema } from "./style";
import type { ChatService } from "./service";

let tmp: string;
let store: SqliteChatStore;
let admin: SqliteChatAdminStore;

const adminApp = () => {
  const app = express();
  app.use("/api/chat-admin", createChatAdminRouter({ store, admin, resolveUser: async () => ({ email: "cale@example.com", role: "member", isFinalApprover: true }) }));
  return app;
};
const publicApp = () => {
  const service: ChatService = { handle: async () => ({ status: 200, body: {} }) };
  const app = express();
  app.use(
    "/api/chat",
    createChatRouter(service, "salt", async (target) => {
      const style = await getStyle(target);
      return { target, enabled: false, style, fontStack: FONT_STACKS[style.fontFamily] };
    }),
  );
  return app;
};

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "chat-style-"));
  const dbPath = path.join(tmp, "app.db");
  runSqliteMigrations(dbPath);
  store = new SqliteChatStore(dbPath);
  admin = new SqliteChatAdminStore(dbPath);
});
afterAll(() => {
  store.close();
  admin.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("contrast", () => {
  it("measures black on white as 21 to 1 and white on white as 1 to 1", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
  });
  it("passes both built-in looks, so a fresh install is readable", () => {
    expect(contrastProblems(DEFAULT_STYLES.alpine)).toEqual([]);
    expect(contrastProblems(DEFAULT_STYLES.cozy)).toEqual([]);
  });
  it("names the pair that is too faint", () => {
    const faint = { ...DEFAULT_STYLES.alpine, accentColor: "#f26422" };
    const problems = contrastProblems(faint);
    expect(problems.map((p) => p.what).join("|")).toContain("Send button");
    expect(problems.map((p) => p.what).join("|")).toContain("links inside the assistant's answers");
    expect(problems.every((p) => p.ratio < 4.5)).toBe(true);
  });
});

describe("the look is saved per target", () => {
  it("starts from each store's default and says it is not customized", async () => {
    const alpine = await request(adminApp()).get("/api/chat-admin/alpine-dev/style");
    expect(alpine.body.customized).toBe(false);
    expect(alpine.body.style.assistantName).toBe("Alpine Dryers Assistant");
    const cozy = await request(adminApp()).get("/api/chat-admin/cozy-live/style");
    expect(cozy.body.style.primaryColor).toBe("#9d1c20");
  });

  it("changes one target and leaves the other three alone", async () => {
    const style = { ...DEFAULT_STYLES.alpine, primaryColor: "#0b3d91", assistantName: "Gear Helper" };
    const ok = await request(adminApp()).put("/api/chat-admin/alpine-dev/style").send({ style });
    expect(ok.status).toBe(200);
    expect((await request(adminApp()).get("/api/chat-admin/alpine-dev/style")).body.style.assistantName).toBe("Gear Helper");
    for (const other of ["alpine-live", "cozy-dev", "cozy-live"]) {
      const res = await request(adminApp()).get(`/api/chat-admin/${other}/style`);
      expect(res.body.style.assistantName).not.toBe("Gear Helper");
      expect(res.body.customized).toBe(false);
    }
    const audit = (await request(adminApp()).get("/api/chat-admin/alpine-dev/audit")).body.rows;
    expect(audit.some((a: { action: string; detail: string }) => a.action === "style-fields" && a.detail.includes("primaryColor") && a.detail.includes("assistantName"))).toBe(true);
  });

  it("needs the typed confirm on a live target but not on a test target", async () => {
    const style = { ...DEFAULT_STYLES.alpine, launcherText: "Ask us" };
    const refused = await request(adminApp()).put("/api/chat-admin/alpine-live/style").send({ style });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("CONFIRM_REQUIRED");
    expect((await getStyle("alpine-live")).launcherText).toBe("Chat With Questions");
    const ok = await request(adminApp()).put("/api/chat-admin/alpine-live/style").send({ style, confirmTarget: "alpine live" });
    expect(ok.status).toBe(200);
    expect((await getStyle("alpine-live")).launcherText).toBe("Ask us");
  });

  it("refuses colors that are not #rrggbb, faint text, an http picture, an unknown font, and a missing name", async () => {
    const bad = async (patch: Record<string, unknown>) =>
      request(adminApp()).put("/api/chat-admin/alpine-dev/style").send({ style: { ...DEFAULT_STYLES.alpine, ...patch } });
    expect((await bad({ primaryColor: "red" })).status).toBe(400);
    expect((await bad({ primaryColor: "url(javascript:1)" })).status).toBe(400);
    const faint = await bad({ panelBackground: "#ffffff", panelText: "#cccccc" });
    expect(faint.status).toBe(400);
    expect(faint.body.message).toContain("contrast");
    expect((await bad({ avatarUrl: "http://example.com/a.png" })).status).toBe(400);
    expect((await bad({ avatarUrl: "javascript:alert(1)" })).status).toBe(400);
    expect((await bad({ avatarUrl: "/etc/passwd" })).status).toBe(400);
    expect((await bad({ avatarUrl: "/api/chat/avatar/../x.svg" })).status).toBe(400);
    expect((await bad({ fontFamily: "Comic Sans" })).status).toBe(400);
    expect((await bad({ assistantName: "  " })).status).toBe(400);
    expect((await bad({ cornerRadius: 99 })).status).toBe(400);
    expect((await getStyle("alpine-dev")).primaryColor).toBe("#0b3d91");
  });

  it("copies another target's look, with the confirm on a live destination", async () => {
    const noConfirm = await request(adminApp()).post("/api/chat-admin/alpine-live/style/copy-from").send({ fromTarget: "alpine-dev" });
    expect(noConfirm.status).toBe(400);
    const ok = await request(adminApp()).post("/api/chat-admin/alpine-live/style/copy-from").send({ fromTarget: "alpine-dev", confirmTarget: "ALPINE LIVE" });
    expect(ok.status).toBe(200);
    expect((await getStyle("alpine-live")).assistantName).toBe("Gear Helper");
    expect((await request(adminApp()).post("/api/chat-admin/alpine-live/style/copy-from").send({ fromTarget: "alpine-live", confirmTarget: "ALPINE LIVE" })).status).toBe(400);
  });

  it("puts a target back to its default", async () => {
    const res = await request(adminApp()).post("/api/chat-admin/alpine-dev/style/reset").send({});
    expect(res.status).toBe(200);
    expect((await request(adminApp()).get("/api/chat-admin/alpine-dev/style")).body.customized).toBe(false);
    expect((await getStyle("alpine-dev")).assistantName).toBe("Alpine Dryers Assistant");
  });

  it("falls back to the default when a saved value is no longer valid", async () => {
    settings.set("chat_style:cozy-dev", "{not json");
    expect((await getStyle("cozy-dev")).primaryColor).toBe("#9d1c20");
    settings.set("chat_style:cozy-dev", JSON.stringify({ ...DEFAULT_STYLES.cozy, primaryColor: "oops" }));
    expect((await getStyle("cozy-dev")).primaryColor).toBe("#9d1c20");
  });
});

describe("the Alpine look and the header image", () => {
  it("accepts the hosted Alpine mark and fills the new fields on a look saved before they existed", () => {
    const { headingFontFamily: _h, uppercaseHeadings: _u, buttonShape: _b, tagline: _t, launcherGlow: _g, ...older } = DEFAULT_STYLES.cozy;
    const parsed = styleSchema.parse({ ...older, avatarUrl: "/api/chat/avatar/alpine.svg" });
    expect(parsed.headingFontFamily).toBe("same");
    expect(parsed.buttonShape).toBe("pill");
    expect(parsed.tagline).toBe("AI assistant");
    expect(parsed.uppercaseHeadings).toBe(false);
    expect(parsed.launcherGlow).toBe(false);
    expect(DEFAULT_STYLES.alpine.avatarUrl).toBe("/api/chat/avatar/alpine.svg");
  });
  it("serves the white mark publicly with no cookie, and nothing for an unknown name", async () => {
    const ok = await request(publicApp())
      .get("/api/chat/avatar/alpine.svg")
      .buffer(true)
      .parse((res, cb) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (data += c));
        res.on("end", () => cb(null, data));
      });
    expect(ok.status).toBe(200);
    expect(ok.headers["content-type"]).toContain("image/svg+xml");
    expect(ok.headers["set-cookie"]).toBeUndefined();
    expect(String(ok.body)).toContain('fill="#ffffff"');
    expect(String(ok.body)).not.toMatch(/<script/i);
    expect((await request(publicApp()).get("/api/chat/avatar/nope.svg")).status).toBe(404);
    expect((await request(publicApp()).get("/api/chat/avatar/constructor.svg")).status).toBe(404);
  });
});

describe("the public config the widget reads", () => {
  it("returns the look of the website that asked and nothing for an unlisted website", async () => {
    await request(adminApp()).put("/api/chat-admin/cozy-live/style").send({ style: { ...DEFAULT_STYLES.cozy, assistantName: "Cozy Helper" }, confirmTarget: "COZY LIVE" });
    const res = await request(publicApp()).get("/api/chat/config").set("Origin", "https://www.cozywinters.com");
    expect(res.status).toBe(200);
    expect(res.body.target).toBe("cozy-live");
    expect(res.body.style.assistantName).toBe("Cozy Helper");
    expect(res.body.fontStack).toBe("inherit");
    expect(res.headers["access-control-allow-origin"]).toBe("https://www.cozywinters.com");
    expect(res.headers["set-cookie"]).toBeUndefined();
    const alpine = await request(publicApp()).get("/api/chat/config").set("Origin", "https://alpinedryers.com");
    expect(alpine.body.target).toBe("alpine-live");
    expect(alpine.body.style.assistantName).not.toBe("Cozy Helper");
    expect((await request(publicApp()).get("/api/chat/config").set("Origin", "https://evil.example.com")).status).toBe(403);
    expect((await request(publicApp()).get("/api/chat/config")).status).toBe(403);
  });
});
