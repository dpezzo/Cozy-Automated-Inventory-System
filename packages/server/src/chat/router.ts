import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { MESSAGES } from "./engine";
import { hashVisitor } from "./limits";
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
 * The only public chat routes. They are mounted before the hub's session middleware so they can never set a cookie,
 * and they answer only the websites listed in targets.ts.
 */
export function createChatRouter(
  service: ChatService,
  visitorSalt: string,
  /** What the widget needs to draw itself on a page: its look and whether chat is on. Optional so older callers keep working. */
  getPublicConfig?: (target: ChatTarget) => Promise<Record<string, unknown>>,
): Router {
  const router = Router();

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
      const visitorHash = hashVisitor(req.ip ?? "unknown", visitorSalt);
      const result = await service.handle(target, {
        messages: body.messages,
        visitorKey: `${target}:${visitorHash}`,
        meta: { conversationId, origin, pageUrl: cleanPageUrl(body.pageUrl, origin), visitorHash },
      });
      res.status(result.status).json({ ...result.body, conversationId });
    } catch {
      res.status(500).json({ error: MESSAGES.unavailable });
    }
  });

  return router;
}
