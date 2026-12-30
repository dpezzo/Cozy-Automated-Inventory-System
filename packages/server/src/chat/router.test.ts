import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { AbuseGuard } from "./abuseGuard";
import { cleanVisitorName, clientIp, createChatRouter, withCountryHint } from "./router";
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

  it("groups a visitor by a hash and hands the address over separately, to be saved with the chat", async () => {
    const { service, calls } = recordingService();
    await request(makeApp(service)).post("/api/chat").set("Origin", "https://alpinedryers.com").send(goodBody);
    const meta = calls[0]?.input.meta;
    expect(meta?.visitorHash).toMatch(/^[0-9a-f]{16}$/);
    expect(meta?.ip).toContain("127.0.0.1");
    expect(calls[0]?.input.visitorKey).not.toContain("127.0.0.1"); // the limiter key stays a hash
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

  it("serves the widget script publicly with no cookie, and 404s when it is missing", async () => {
    const { service } = recordingService();
    const app = express();
    app.use("/api/chat", createChatRouter(service, "salt", undefined, { widgetSource: () => "console.log('widget');" }));
    const res = await request(app).get("/api/chat/widget.js");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("javascript");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.text).toContain("widget");
    const again = await request(app).get("/api/chat/widget.js").set("If-None-Match", res.headers.etag as string);
    expect(again.status).toBe(304);
    const none = express();
    none.use("/api/chat", createChatRouter(service, "salt", undefined, { widgetSource: () => null }));
    expect((await request(none).get("/api/chat/widget.js")).status).toBe(404);
  });
});

describe("public feedback route", () => {
  const convo = "11111111-1111-4111-8111-111111111111";
  function appWith(setFeedback: (t: string, c: string, n: number, r: "up" | "down") => Promise<boolean>) {
    const { service } = recordingService();
    const app = express();
    app.use(express.json());
    app.use("/api/chat", createChatRouter(service, "salt", undefined, { setFeedback: setFeedback as never }));
    return app;
  }

  it("saves a rating for the target the website belongs to, never a cookie", async () => {
    const calls: unknown[][] = [];
    const app = appWith(async (...a) => { calls.push(a); return true; });
    const res = await request(app).post("/api/chat/feedback").set("Origin", "https://dev.alpinedryers.com").send({ conversationId: convo, replyNumber: 2, rating: "down" });
    expect(res.status).toBe(200);
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(res.headers["access-control-allow-origin"]).toBe("https://dev.alpinedryers.com");
    expect(calls[0]).toEqual(["alpine-dev", convo, 2, "down"]);
  });

  it("refuses unlisted websites, bad input, and reports a reply that is not there", async () => {
    const app = appWith(async () => false);
    const good = { conversationId: convo, replyNumber: 1, rating: "up" };
    expect((await request(app).post("/api/chat/feedback").set("Origin", "https://evil.example.com").send(good)).status).toBe(403);
    expect((await request(app).post("/api/chat/feedback").send(good)).status).toBe(403);
    for (const bad of [{ ...good, rating: "meh" }, { ...good, replyNumber: 0 }, { ...good, replyNumber: 1.5 }, { ...good, conversationId: "not-a-uuid" }]) {
      expect((await request(app).post("/api/chat/feedback").set("Origin", "https://alpinedryers.com").send(bad)).status).toBe(400);
    }
    expect((await request(app).post("/api/chat/feedback").set("Origin", "https://alpinedryers.com").send(good)).status).toBe(404);
  });

  it("answers the preflight only for listed websites and limits how often one visitor can rate", async () => {
    const app = appWith(async () => true);
    expect((await request(app).options("/api/chat/feedback").set("Origin", "https://alpinedryers.com")).status).toBe(204);
    expect((await request(app).options("/api/chat/feedback").set("Origin", "https://evil.example.com")).status).toBe(403);
    let last = 200;
    for (let i = 0; i < 32; i += 1) last = (await request(app).post("/api/chat/feedback").set("Origin", "https://alpinedryers.com").send({ conversationId: convo, replyNumber: 1, rating: "up" })).status;
    expect(last).toBe(429);
  });
});

describe("chat location", () => {
  it("passes the looked-up location to the saved chat, and a failing lookup never stops a chat", async () => {
    const { service, calls } = recordingService();
    const ok = express();
    ok.use(express.json());
    ok.use("/api/chat", createChatRouter(service, "salt", undefined, { lookupLocation: () => ({ country: "US", region: "Ohio", city: "Akron" }) }));
    await request(ok).post("/api/chat").set("Origin", "https://dev.alpinedryers.com").send(goodBody);
    expect(calls[0]?.input.meta?.location).toEqual({ country: "US", region: "Ohio", city: "Akron" });

    const bad = recordingService();
    const app = express();
    app.use(express.json());
    app.use("/api/chat", createChatRouter(bad.service, "salt", undefined, { lookupLocation: () => { throw new Error("db broken"); } }));
    const res = await request(app).post("/api/chat").set("Origin", "https://dev.alpinedryers.com").send(goodBody);
    expect(res.status).toBe(200);
    expect(bad.calls[0]?.input.meta?.location).toBeNull();
  });
});

describe("the visitor's real address", () => {
  const req = (ip: string | undefined, xff?: string, realIp?: string) =>
    ({ ip, headers: { ...(xff === undefined ? {} : { "x-forwarded-for": xff }), ...(realIp === undefined ? {} : { "x-real-ip": realIp }) } }) as Parameters<typeof clientIp>[0];
  it("on Railway, uses the visitor address its edge puts in X-Real-IP (not the edge server's own address)", () => {
    expect(clientIp(req("152.233.30.101", "69.143.221.115, 152.233.30.101", "69.143.221.115"), true)).toBe("69.143.221.115");
    expect(clientIp(req("152.233.30.101", "69.143.221.115, 152.233.30.101"), true)).toBe("69.143.221.115");
    expect(clientIp(req("152.233.30.101", "garbage", "also garbage"), true)).toBe("152.233.30.101");
  });
  it("uses the connection's own address when it is a public one, and ignores the forwarded-for header", () => {
    expect(clientIp(req("8.8.8.8", "1.2.3.4", "5.6.7.8"), false)).toBe("8.8.8.8");
  });
  it("behind an internal proxy, takes the nearest public address from the right of the header", () => {
    expect(clientIp(req("100.64.0.5", "9.9.9.9, 100.64.0.2"), false)).toBe("9.9.9.9");
    expect(clientIp(req("10.0.0.1", "1.1.1.1, 8.8.8.8, 10.0.0.9"), false)).toBe("8.8.8.8"); // an address typed by the visitor (left) never wins
  });
  it("falls back to the connection address when the header has nothing usable", () => {
    expect(clientIp(req("100.64.0.5"), false)).toBe("100.64.0.5");
    expect(clientIp(req("100.64.0.5", "garbage, 10.1.1.1"), false)).toBe("100.64.0.5");
    expect(clientIp(req(undefined), false)).toBeUndefined();
  });
});

describe("country reported by the visitor's browser", () => {
  const full = { country: "US", region: "Ohio", city: "Akron" };
  it("is used only when the IP lookup found nothing", () => {
    expect(withCountryHint(full, "CA")).toEqual(full);
    expect(withCountryHint(null, "CA")).toEqual({ country: "CA", region: null, city: null });
    expect(withCountryHint({ country: null, region: null, city: null }, "CA")).toEqual({ country: "CA", region: null, city: null });
  });
  it("ignores anything that is not a real two-letter country code", () => {
    for (const bad of ["ca", "USA", "X", "XX", "T1", "<b>", 5, null, undefined, { a: 1 }]) expect(withCountryHint(null, bad)).toBeNull();
  });
  it("reaches the saved chat through the public route", async () => {
    const { service, calls } = recordingService();
    const app = express();
    app.use(express.json());
    app.use("/api/chat", createChatRouter(service, "salt"));
    await request(app).post("/api/chat").set("Origin", "https://dev.alpinedryers.com").send({ ...goodBody, country: "CA" });
    expect(calls[0]?.input.meta?.location).toEqual({ country: "CA", region: null, city: null });
  });
});

describe("the optional first name", () => {
  it("keeps real names, trims and tidies them, and caps the length", () => {
    expect(cleanVisitorName("  Dana ")).toBe("Dana");
    expect(cleanVisitorName("Mary   Ann")).toBe("Mary Ann");
    expect(cleanVisitorName("Jos\u00e9")).toBe("Jos\u00e9");
    expect(cleanVisitorName("O'Brien-Smith Jr.")).toBe("O'Brien-Smith Jr.");
    expect(cleanVisitorName("a".repeat(80))?.length).toBe(30);
  });
  it("drops markup, digits, symbols and anything that is not a name", () => {
    expect(cleanVisitorName("<script>alert(1)</script>")).toBe("scriptalertscript");
    expect(cleanVisitorName("Dana 555-1234 @home")).toBe("Dana - home"); // digits and symbols go; this is display-only text
    for (const bad of ["", "   ", "1234", "!!!", "---", 7, null, undefined, { a: 1 }]) expect(cleanVisitorName(bad)).toBeNull();
  });
  it("reaches the saved chat through the public route, cleaned", async () => {
    const { service, calls } = recordingService();
    const app = express();
    app.use(express.json());
    app.use("/api/chat", createChatRouter(service, "salt"));
    await request(app).post("/api/chat").set("Origin", "https://dev.alpinedryers.com").send({ ...goodBody, visitorName: "  Dana<b> " });
    expect(calls[0]?.input.meta?.visitorName).toBe("Danab");
  });
});

describe("public chat route: spam protection", () => {
  const origin = "https://dev.alpinedryers.com";
  const appWith = (service: ChatService, guard: AbuseGuard) => {
    const app = express();
    app.use(express.json());
    app.use("/api/chat", createChatRouter(service, "salt", undefined, { abuseGuard: guard }));
    return app;
  };

  it("refuses a request whose hidden field is filled in, then blocks that visitor, without calling the service", async () => {
    const { service, calls } = recordingService();
    const app = appWith(service, new AbuseGuard());
    const bot = await request(app).post("/api/chat").set("Origin", origin).send({ ...goodBody, sbot_trap_x: "http://spam.example" });
    expect(bot.status).toBe(400);
    const next = await request(app).post("/api/chat").set("Origin", origin).send(goodBody);
    expect(next.status).toBe(429);
    expect(calls).toHaveLength(0);
  });

  it("lets an empty hidden field through", async () => {
    const { service, calls } = recordingService();
    const res = await request(appWith(service, new AbuseGuard())).post("/api/chat").set("Origin", origin).send({ ...goodBody, sbot_trap_x: "" });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("applies the hourly limit before the AI is called", async () => {
    const { service, calls } = recordingService();
    const app = appWith(service, new AbuseGuard(2));
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await request(app).post("/api/chat").set("Origin", origin).send(goodBody)).status);
    expect(statuses).toEqual([200, 200, 429]);
    expect(calls).toHaveLength(2);
  });

  it("blocks a visitor who keeps getting turned away for sending too fast", async () => {
    const { service, calls } = recordingService(429, { error: "slow down" });
    const app = appWith(service, new AbuseGuard());
    for (let i = 0; i < 5; i++) await request(app).post("/api/chat").set("Origin", origin).send(goodBody);
    expect(calls).toHaveLength(5);
    const blocked = await request(app).post("/api/chat").set("Origin", origin).send(goodBody);
    expect(blocked.status).toBe(429);
    expect(calls).toHaveLength(5); // the sixth never reached the service
  });

  it("passes the visitor's IP address to be saved with the chat", async () => {
    const { service, calls } = recordingService();
    await request(appWith(service, new AbuseGuard())).post("/api/chat").set("Origin", origin).send(goodBody);
    expect(calls[0]?.input.meta?.ip).toMatch(/\d/);
  });
});
