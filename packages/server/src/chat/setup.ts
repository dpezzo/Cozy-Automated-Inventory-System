import type { Express, Router } from "express";
import { defaultSqlitePath } from "../config/paths";
import { getRepository } from "../db";
import { createChatAdminRouter } from "./adminRouter";
import { PostgresChatAdminStore, SqliteChatAdminStore, type ChatAdminStore } from "./adminStore";
import { createAnthropicModel } from "./model";
import { startChatPurgeJob } from "./purge";
import { createChatRouter } from "./router";
import { createChatService } from "./service";
import { getRetentionDays, isChatEnabled } from "./chatSettings";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getLinks } from "./links";
import { createGeoLookup } from "./geo";
import { FONT_STACKS, getStyle } from "./style";
import { PostgresChatStore, SqliteChatStore, type ChatStore } from "./store";

/** The widget script is a plain file next to this one (copied into dist by the build). Read once, on first request. */
let widgetCache: string | null | undefined;
function readWidgetSource(): string | null {
  if (widgetCache === undefined) {
    try {
      widgetCache = readFileSync(path.join(__dirname, "widget", "widget.js"), "utf8");
    } catch {
      widgetCache = null;
    }
  }
  return widgetCache;
}

/**
 * Connects the chat module to the hub: mounts the public chat route and starts the cleanup job. Everything here
 * is wrapped so a problem in chat can never stop the hub from starting. The bot stays off for every target until
 * a person turns it on in settings, and it also needs ANTHROPIC_API_KEY (without one every chat gets the polite
 * "not available" answer).
 */
export async function setupChat(app: Express, driver: "sqlite" | "postgres"): Promise<{ stop(): void; adminRouter?: Router }> {
  try {
    let store: ChatStore;
    let adminStore: ChatAdminStore;
    if (driver === "postgres") {
      const { getPool } = await import("../db/pgPool");
      store = new PostgresChatStore(getPool());
      adminStore = new PostgresChatAdminStore(getPool());
    } else {
      store = new SqliteChatStore(defaultSqlitePath());
      adminStore = new SqliteChatAdminStore(defaultSqlitePath());
    }
    const apiKey = process.env.ANTHROPIC_API_KEY;
    const model = apiKey ? createAnthropicModel({ apiKey, model: process.env.CHAT_MODEL ?? "claude-haiku-5-5" }) : null;
    // The admin test box may try these models side by side; any other name is refused.
    const TESTABLE_MODELS = new Set(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    const testModels = new Map<string, ReturnType<typeof createAnthropicModel>>();
    const modelFor = (name: string) => {
      if (!apiKey || !TESTABLE_MODELS.has(name)) return null;
      let m = testModels.get(name);
      if (!m) {
        m = createAnthropicModel({ apiKey, model: name });
        testModels.set(name, m);
      }
      return m;
    };
    const service = createChatService({ store, model, modelFor });
    const geo = createGeoLookup();
    const salt = process.env.CHAT_VISITOR_SALT ?? process.env.SESSION_SECRET ?? "chat";
    app.use(
      "/api/chat",
      createChatRouter(
        service,
        salt,
        async (target) => {
          const style = await getStyle(target);
          return {
            target,
            enabled: await isChatEnabled(target),
            style,
            fontStack: FONT_STACKS[style.fontFamily],
            headingFontStack: style.headingFontFamily === "same" ? FONT_STACKS[style.fontFamily] : FONT_STACKS[style.headingFontFamily],
            links: getLinks(target),
            retentionDays: await getRetentionDays(target),
          };
        },
        {
          setFeedback: (target, conversationId, replyNumber, rating) => store.setFeedback(target, conversationId, replyNumber, rating),
          widgetSource: readWidgetSource,
          lookupLocation: geo.lookup,
        },
      ),
    );
    const purge = startChatPurgeJob(store);
    // eslint-disable-next-line no-console
    console.log(`Chat module ready (${model ? "AI key found" : "no AI key, chats will answer 'not available'"}; every target is off until switched on).`);
    // The admin screens' routes. index.ts mounts this after the hub's sign-in, never before it.
    const adminRouter = createChatAdminRouter({
      store,
      admin: adminStore,
      testChat: (target, input) => service.testChat(target, input),
      resolveUser: async (req) => {
        if (!req.session?.userId) return null;
        const user = await getRepository().findUserById(req.session.userId);
        if (!user || !user.isActive) return null;
        return { email: user.email, role: user.role, isFinalApprover: user.isFinalApprover ?? false };
      },
    });
    return { stop: () => { purge.stop(); geo.stop(); }, adminRouter };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("Chat module could not start (the rest of the hub is unaffected):", err instanceof Error ? err.message : err);
    return { stop: () => undefined };
  }
}
