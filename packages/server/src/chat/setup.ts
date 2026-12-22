import type { Express } from "express";
import { defaultSqlitePath } from "../config/paths";
import { createAnthropicModel } from "./model";
import { startChatPurgeJob } from "./purge";
import { createChatRouter } from "./router";
import { createChatService } from "./service";
import { PostgresChatStore, SqliteChatStore, type ChatStore } from "./store";

/**
 * Connects the chat module to the hub: mounts the public chat route and starts the cleanup job. Everything here
 * is wrapped so a problem in chat can never stop the hub from starting. The bot stays off for every target until
 * a person turns it on in settings, and it also needs ANTHROPIC_API_KEY (without one every chat gets the polite
 * "not available" answer).
 */
export async function setupChat(app: Express, driver: "sqlite" | "postgres"): Promise<{ stop(): void }> {
  try {
    let store: ChatStore;
    if (driver === "postgres") {
      const { getPool } = await import("../db/pgPool");
      store = new PostgresChatStore(getPool());
    } else {
      store = new SqliteChatStore(defaultSqlitePath());
    }
    const apiKey = process.env.ANTHROPIC_API_KEY;
    const model = apiKey ? createAnthropicModel({ apiKey, model: process.env.CHAT_MODEL ?? "claude-haiku-5-5" }) : null;
    const service = createChatService({ store, model });
    const salt = process.env.CHAT_VISITOR_SALT ?? process.env.SESSION_SECRET ?? "chat";
    app.use("/api/chat", createChatRouter(service, salt));
    const purge = startChatPurgeJob(store);
    // eslint-disable-next-line no-console
    console.log(`Chat module ready (${model ? "AI key found" : "no AI key, chats will answer 'not available'"}; every target is off until switched on).`);
    return { stop: () => purge.stop() };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("Chat module could not start (the rest of the hub is unaffected):", err instanceof Error ? err.message : err);
    return { stop: () => undefined };
  }
}
