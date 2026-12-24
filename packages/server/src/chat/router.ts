import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { Router, type Request, type Response } from "express";
import { AVATARS } from "./avatars";
import { MESSAGES } from "./engine";
import { isPrivateIp } from "./geo";
import { hashVisitor, WindowLimiter } from "./limits";
import type { ChatService } from "./service";
import { resolveTarget, type ChatTarget } from "./targets";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 64 * 1024;

function allow(res: Response, origin: string) {
  res.set("Access-Control-Allow-Origin", origin);
  res.set("Vary", "Origin");
}

function cleanPageUrl(raw: unknown, origin: string): string | null {
  if (typeof raw !== "string" || raw.length > 500) return null;
  try {
    const u = new URL(raw);
    return u.origin === origin ? `${u.origin}${u.pathname}` : null; // path only: no query strings or fragments
  } catch {
    return null;
  }
}

/**
 * The visitor's real address. On Railway the connection arrives through the host's own proxies, so Express can see an
 * internal address (and a different one from request to request). When that happens, take the nearest public address
 * from the forwarded-for header, reading from the right so an address the visitor typed in cannot win. When the request
 * did not come through an internal proxy, the header is ignored.
 */
export function clientIp(req: Pick<Request, "ip" | "headers">): string | undefined {
  const direct = req.ip;
  if (direct && !isPrivateIp(direct)) return direct;
  const raw = req.headers["x-forwarded-for"];
  const chain = (Array.isArray(raw) ? raw.join(",") : raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = chain.length - 1; i >= 0; i--) {
    const ip = chain[i] as string;
    if (isIP(ip.startsWith("::ffff:") ? ip.slice(7) : ip) !== 0 && !isPrivateIp(ip)) return ip;
  }
  return direct;
}

function safeLocation(extras: ChatRouterExtras, ip: string | undefined) {
  try {
    return extras.lookupLocation?.(ip) ?? null;
  } catch {
    return null; // a location problem must never stop a chat
  }
}

/**
 * The only public chat routes. They are mounted before the hub's session middleware so they can never set a cookie,
 * and they answer only the websites listed in targets.ts.
 */
export interface ChatRouterExtras {
  /** Saves a thumbs up or down on one reply. Returns false when there is no such reply in this target. */
  setFeedback?: (target: ChatTarget, conversationId: string, replyNumber: number, rating: "up" | "down") => Promise<boolean>;
  /** The widget script served at /api/chat/widget.js. Null when the file could not be found. */
  widgetSource?: () => string | null;
  /** Country, region and city for a visitor's IP (never stored, only the result is). Null when unknown or not set up. */
  lookupLocation?: (ip: string | undefined) => { country: string | null; region: string | null; city: string | null } | null;
}

export function createChatRouter(
  service: ChatService,
  visitorSalt: string,
  /** What the widget needs to draw itself on a page: its look and whether chat is on. Optional so older callers keep working. */
  getPublicConfig?: (target: ChatTarget) => Promise<Record<string, unknown>>,
  extras: ChatRouterExtras = {},
): Router {
  const router = Router();
  const feedbackLimiter = new WindowLimiter(30, 60_000);

  // TEMPORARY diagnostic (removed in the next commit): shows the caller's own address headers so the real-IP rule can be set correctly.
  router.get("/_ipdebug", (req: Request, res: Response) => {
    const h = req.headers;
    res.set("Cache-Control", "no-store").json({
      ip: req.ip,
      xff: h["x-forwarded-for"] ?? null,
      realIp: h["x-real-ip"] ?? null,
      cf: h["cf-connecting-ip"] ?? null,
      forwarded: h["forwarded"] ?? null,
      trueClient: h["true-client-ip"] ?? null,
      envoy: h["x-envoy-external-address"] ?? null,
      railwayEdge: h["x-railway-edge"] ?? null,
    });
  });

  // Small header images (the site's own mark, in white). Public and cacheable; only names in AVATARS exist.
  router.get("/avatar/:name.svg", (req: Request, res: Response) => {
    const svg = Object.prototype.hasOwnProperty.call(AVATARS, req.params.name ?? "") ? AVATARS[req.params.name as string] : undefined;
    if (!svg) {
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    res.set({
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'none'",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    res.send(svg);
  });

  // The widget script itself. Public, no cookies, safe to cache briefly; it only works on the listed websites.
  router.get("/widget.js", (_req: Request, res: Response) => {
    const source = extras.widgetSource?.() ?? null;
    if (!source) {
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    const etag = `"${createHash("sha1").update(source).digest("hex").slice(0, 16)}"`;
    res.set({
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    if (_req.get("if-none-match") === etag) {
      res.status(304).end();
      return;
    }
    res.send(source);
  });

  router.options("/feedback", (req: Request, res: Response) => {
    const origin = req.get("origin");
    if (!resolveTarget(origin) || !origin) {
      res.status(403).end();
      return;
    }
    allow(res, origin);
    res.set("Access-Control-Allow-Methods", "POST");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Access-Control-Max-Age", "600");
    res.status(204).end();
  });

  // A thumbs up or down on one of the bot's replies. Same allow-list as chat; the target comes from the website.
  router.post("/feedback", async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const origin = req.get("origin");
    const target = resolveTarget(origin);
    if (!target || !origin || !extras.setFeedback) {
      res.status(403).json({ error: "This website is not allowed to use the assistant." });
      return;
    }
    allow(res, origin);
    const body = (req.body ?? {}) as { conversationId?: unknown; replyNumber?: unknown; rating?: unknown };
    const replyNumber = Number(body.replyNumber);
    if (typeof body.conversationId !== "string" || !UUID.test(body.conversationId) || !Number.isInteger(replyNumber) || replyNumber < 1 || replyNumber > 200 || (body.rating !== "up" && body.rating !== "down")) {
      res.status(400).json({ error: "That feedback could not be read." });
      return;
    }
    if (!feedbackLimiter.allow(`${target}:${hashVisitor(req.ip ?? "unknown", visitorSalt)}`)) {
      res.status(429).json({ error: MESSAGES.tooFast });
      return;
    }
    try {
      const saved = await extras.setFeedback(target, body.conversationId, replyNumber, body.rating);
      res.status(saved ? 200 : 404).json(saved ? { ok: true } : { error: "That reply was not found." });
    } catch {
      res.status(500).json({ error: MESSAGES.unavailable });
    }
  });

  // The widget asks for its look when the page loads. Same allow-list as chat itself; no cookies, no visitor data.
  router.get("/config", async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const origin = req.get("origin");
    const target = resolveTarget(origin);
    if (!target || !origin || !getPublicConfig) {
      res.status(403).json({ error: "This website is not allowed to use the assistant." });
      return;
    }
    allow(res, origin);
    try {
      res.json(await getPublicConfig(target));
    } catch {
      res.status(500).json({ error: MESSAGES.unavailable });
    }
  });

  router.options("/", (req: Request, res: Response) => {
    const origin = req.get("origin");
    if (!resolveTarget(origin) || !origin) {
      res.status(403).end();
      return;
    }
    allow(res, origin);
    res.set("Access-Control-Allow-Methods", "POST");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Access-Control-Max-Age", "600");
    res.status(204).end();
  });

  router.post("/", async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const origin = req.get("origin");
    const target: ChatTarget | null = resolveTarget(origin);
    if (!target || !origin) {
      res.status(403).json({ error: "This website is not allowed to use the assistant." });
      return;
    }
    allow(res, origin);
    if (Number(req.get("content-length") ?? 0) > MAX_BODY_BYTES) {
      res.status(413).json({ error: "That message is too large." });
      return;
    }
    try {
      const body = (req.body ?? {}) as { messages?: unknown; conversationId?: unknown; pageUrl?: unknown };
      const conversationId = typeof body.conversationId === "string" && UUID.test(body.conversationId) ? body.conversationId : randomUUID();
      const ip = clientIp(req);
      const visitorHash = hashVisitor(ip ?? "unknown", visitorSalt);
      const result = await service.handle(target, {
        messages: body.messages,
        visitorKey: `${target}:${visitorHash}`,
        meta: { conversationId, origin, pageUrl: cleanPageUrl(body.pageUrl, origin), visitorHash, location: safeLocation(extras, ip) },
      });
      res.status(result.status).json({ ...result.body, conversationId });
    } catch {
      res.status(500).json({ error: MESSAGES.unavailable });
    }
  });

  return router;
}
