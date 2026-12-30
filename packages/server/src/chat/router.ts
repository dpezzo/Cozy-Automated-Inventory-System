import { AbuseGuard } from "./abuseGuard";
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

/** True when running on Railway, which sets these variables itself. Its edge servers overwrite any X-Real-IP a visitor sends. */
const onRailway = () => Boolean(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_PROJECT_ID);

const validIp = (ip: string) => isIP(ip.startsWith("::ffff:") ? ip.slice(7) : ip) !== 0;

/**
 * The visitor's real address. Behind a host's proxies, Express's own req.ip is the proxy (on Railway, one of its edge
 * servers, a different one from request to request), so the same visitor would look like different people.
 * - On Railway: use X-Real-IP, which its edge sets itself (checked: a fake one sent by a visitor is overwritten), else the
 *   first X-Forwarded-For entry.
 * - Anywhere else: use the connection's address; only when that is an internal proxy address, take the nearest public
 *   address from the right of X-Forwarded-For, so an address typed by the visitor (on the left) can never win.
 */
export function clientIp(req: Pick<Request, "ip" | "headers">, railway: boolean = onRailway()): string | undefined {
  const header = (name: string) => {
    const v = req.headers[name];
    return (Array.isArray(v) ? v.join(",") : v ?? "").trim();
  };
  if (railway) {
    const real = header("x-real-ip");
    if (real && validIp(real)) return real;
    const first = header("x-forwarded-for").split(",")[0]?.trim();
    if (first && validIp(first)) return first;
    return req.ip;
  }
  const direct = req.ip;
  if (direct && !isPrivateIp(direct)) return direct;
  const chain = header("x-forwarded-for").split(",").map((x) => x.trim()).filter(Boolean);
  for (let i = chain.length - 1; i >= 0; i--) {
    const ip = chain[i] as string;
    if (validIp(ip) && !isPrivateIp(ip)) return ip;
  }
  return direct;
}

/** The country the visitor's browser reported (from Cloudflare). Used only when the IP lookup found nothing; the IP lookup wins. */
export function withCountryHint(
  found: { country: string | null; region: string | null; city: string | null } | null,
  hint: unknown,
): { country: string | null; region: string | null; city: string | null } | null {
  if (found && (found.country || found.region || found.city)) return found;
  if (typeof hint === "string" && /^[A-Z]{2}$/.test(hint) && hint !== "XX" && hint !== "T1") return { country: hint, region: null, city: null };
  return found;
}

/** A first name typed by the shopper, made safe to store and show: letters, spaces, hyphens, apostrophes and periods only, up to 30 characters. Null when empty or not a name. */
export function cleanVisitorName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\s'.-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 30)
    .trim();
  return /\p{L}/u.test(name) ? name : null;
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
  /** Test hook: replaces the abuse guard (hourly limit, strikes, one-hour blocks). */
  abuseGuard?: AbuseGuard;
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
  const guard = extras.abuseGuard ?? new AbuseGuard();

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
      const body = (req.body ?? {}) as { messages?: unknown; conversationId?: unknown; pageUrl?: unknown; country?: unknown; visitorName?: unknown; sbot_trap_x?: unknown };
      const conversationId = typeof body.conversationId === "string" && UUID.test(body.conversationId) ? body.conversationId : randomUUID();
      const ip = clientIp(req);
      const visitorHash = hashVisitor(ip ?? "unknown", visitorSalt);
      const guardKey = `${target}:${visitorHash}`;
      if (guard.isBlocked(guardKey)) {
        res.status(429).json({ error: MESSAGES.tooFast });
        return;
      }
      // A hidden field no person can see or fill in: if it has text, a script sent this. Block it before any AI cost.
      if (typeof body.sbot_trap_x === "string" && body.sbot_trap_x.trim() !== "") {
        guard.block(guardKey);
        res.status(400).json({ error: "Request not accepted." });
        return;
      }
      if (!guard.allowHourly(guardKey)) {
        guard.strike(guardKey);
        res.status(429).json({ error: MESSAGES.tooFast });
        return;
      }
      const result = await service.handle(target, {
        messages: body.messages,
        visitorKey: `${target}:${visitorHash}`,
        meta: { conversationId, origin, pageUrl: cleanPageUrl(body.pageUrl, origin), visitorHash, location: withCountryHint(safeLocation(extras, ip), body.country), visitorName: cleanVisitorName(body.visitorName), ip: ip ?? null },
      });
      if (result.status === 429) guard.strike(guardKey);
      res.status(result.status).json({ ...result.body, conversationId });
    } catch {
      res.status(500).json({ error: MESSAGES.unavailable });
    }
  });

  return router;
}
