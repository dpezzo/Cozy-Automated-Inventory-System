import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { createChatRouter } from "./router";
import type { ChatService } from "./service";

function makeApp(service: ChatService) {
  const app = express();
  app.use(express.json());
  app.use("/api/chat", createChatRouter(service, "salt"));
  return app;
}
function recordingService(status = 200, body: Record<string, unknown> = { reply: "Hi", suggestContact: false }) {
  const calls: { target: string; input: Parameters<ChatService["handle"]>[1] }[] = [];
  const service: ChatService = { handle: async (target, input) => { calls.push({ target, input }); return { status, body }; } };
  return { service, calls };
}
const goodBody = { messages: [{ role: "user", content: "hello" }] };

describe("public chat route", () => {
  it("answers a listed website and sends the matching CORS header, never a cookie", async () => {
    const { service, calls } = recordingService();
    const res = await request(makeApp(service)).post("/api/chat").set("Origin", "https://dev.alpinedryers.com").send(goodBody);
    expect(res.status).toBe(200);
    expect(res.body.reply).toBe("Hi");
    expect(res.body.conversationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers["access-control-allow-origin"]).toBe("https://dev.alpinedryers.com");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(calls[0]?.target).toBe("alpine-dev");
  });

  it("sends each website to its own target", async () => {
    for (const [origin, target] of [["https://alpinedryers.com", "alpine-live"], ["https://www.cozywinters.com", "cozy-live"], ["https://dev.cozywinters.com", "cozy-dev"]] as const) {
      const { service, calls } = recordingService();
      await request(makeApp(service)).post("/api/chat").set("Origin", origin).send(goodBody);
      expect(calls[0]?.target).toBe(target);
    }
  });

  it("refuses an unlisted, missing or look-alike origin without calling the chat service", async () => {
    const { service, calls } = recordingService();
    const app = makeApp(service);
    expect((await request(app).post("/api/chat").set("Origin", "https://evil.example.com").send(goodBody)).status).toBe(403);
    expect((await request(app).post("/api/chat").send(goodBody)).status).toBe(403);
    expect((await request(app).post("/api/chat").set("Origin", "https://alpinedryers.com.evil.example").send(goodBody)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("answers the browser's preflight only for listed websites", async () => {
    const { service } = recordingService();
    const app = makeApp(service);
    const ok = await request(app).options("/api/chat").set("Origin", "https://alpinedryers.com");
    expect(ok.status).toBe(204);
    expect(ok.headers["access-control-allow-origin"]).toBe("https://alpinedryers.com");
    expect(ok.headers["access-control-allow-methods"]).toBe("POST");
    expect((await request(app).options("/api/chat").set("Origin", "https://evil.example.com")).status).toBe(403);
  });

  it("keeps a valid conversation id, replaces a bad one, and keeps only same-site page paths", async () => {
    const { service, calls } = recordingService();
    const app = makeApp(service);
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await request(app).post("/api/chat").set("Origin", "https://alpinedryers.com").send({ ...goodBody, conversationId: id, pageUrl: "https://alpinedryers.com/products?x=1#top" });
    expect(calls[0]?.input.meta?.conversationId).toBe(id);
    expect(calls[0]?.input.meta?.pageUrl).toBe("https://alpinedryers.com/products");
    await request(app).post("/api/chat").set("Origin", "https://alpinedryers.com").send({ ...goodBody, conversationId: "not-a-uuid", pageUrl: "https://elsewhere.com/x" });
    expect(calls[1]?.input.meta?.conversationId).not.toBe("not-a-uuid");
    expect(calls[1]?.input.meta?.pageUrl).toBeNull();
  });

  it("does not keep the visitor's address, only a hash", async () => {
    const { service, calls } = recordingService();
    await request(makeApp(service)).post("/api/chat").set("Origin", "https://alpinedryers.com").send(goodBody);
    const meta = calls[0]?.input.meta;
    expect(meta?.visitorHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(calls[0])).not.toContain("127.0.0.1");
  });

  it("passes the engine's error status and message through, with the CORS header so the widget can read it", async () => {
    const { service } = recordingService(429, { error: "slow down" });
    const res = await request(makeApp(service)).post("/api/chat").set("Origin", "https://alpinedryers.com").send(goodBody);
    expect(res.status).toBe(429);
    expect(res.body.error).toBe("slow down");
    expect(res.headers["access-control-allow-origin"]).toBe("https://alpinedryers.com");
  });

  it("returns a polite 500 when the service throws", async () => {
    const service: ChatService = { handle: async () => { throw new Error("boom"); } };
    const res = await request(makeApp(service)).post("/api/chat").set("Origin", "https://alpinedryers.com").send(goodBody);
    expect(res.status).toBe(500);
    expect(res.body.error).toContain("unavailable");
  });
});
