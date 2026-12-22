import { getRetentionDays } from "./chatSettings";
import type { ChatStore } from "./store";
import { CHAT_TARGETS, type ChatTarget } from "./targets";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deletes chats older than each target's retention (live 90 days, dev 14, unless changed). Returns how many were deleted per target. */
export async function purgeExpiredChats(
  store: ChatStore,
  now: number = Date.now(),
  retention: (target: ChatTarget) => Promise<number> = getRetentionDays,
): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {};
  for (const target of CHAT_TARGETS) {
    const days = await retention(target);
    const count = await store.purgeOlderThan(target, new Date(now - days * DAY_MS).toISOString());
    deleted[target] = count;
    if (count > 0) await store.audit(target, "system", "purge", `Deleted ${count} chats older than ${days} days`);
  }
  return deleted;
}

/** Runs the purge a minute after start and then every six hours. A failure is logged and never stops the server. */
export function startChatPurgeJob(store: ChatStore): { stop(): void } {
  const run = async () => {
    try {
      await purgeExpiredChats(store);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("Chat purge failed:", err instanceof Error ? err.message : err);
    }
  };
  const first = setTimeout(run, 60_000);
  const timer = setInterval(run, 6 * 60 * 60 * 1000);
  first.unref?.();
  timer.unref?.();
  return {
    stop() {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
