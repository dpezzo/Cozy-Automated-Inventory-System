/* eslint-disable no-console */
/**
 * Loads the old Replit bot's knowledge file into the chat content for one target (T30).
 *
 *   npx tsx src/scripts/importChatContent.ts <path-to-alpine-knowledge.json> <target> [--publish]
 *
 * Saves a DRAFT unless --publish is given. It writes to whichever database this machine's settings point at
 * (the local SQLite file by default, or DATABASE_URL with DB_DRIVER=postgres), so check that before a live import.
 * Run `npm run migrate` first so the chat tables exist.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { defaultSqlitePath } from "../config/paths";
import { getDbDriver } from "../db";
import { convertReplitKnowledge } from "../chat/content";
import { PostgresChatStore, SqliteChatStore, type ChatStore } from "../chat/store";
import { isChatTarget } from "../chat/targets";

async function main() {
  const [file, target, flag] = process.argv.slice(2);
  if (!file || !target || !isChatTarget(target)) {
    console.error("Usage: importChatContent.ts <knowledge.json> <alpine-live|alpine-dev|cozy-live|cozy-dev> [--publish]");
    process.exit(2);
  }
  const { content, changes, phoneNumbersToConfirm } = convertReplitKnowledge(JSON.parse(readFileSync(file, "utf8")));
  console.log(`Read ${content.products.length} products, ${content.faqs.length} FAQs, ${content.dataSheet.length} data sheet lines, ${content.competitor.length} competitor lines.`);
  for (const c of changes) console.log(`Changed: ${c}`);
  if (phoneNumbersToConfirm.length > 0) console.log(`CONFIRM these phone numbers before going live: ${phoneNumbersToConfirm.join(", ")}`);

  const driver = getDbDriver();
  let store: ChatStore;
  if (driver === "postgres") {
    const { getPool, closePool } = await import("../db/pgPool");
    store = new PostgresChatStore(getPool());
    process.on("exit", () => void closePool());
  } else {
    store = new SqliteChatStore(defaultSqlitePath());
  }
  const status = flag === "--publish" ? "published" : "draft";
  const id = await store.saveContentVersion({ target, status, content: JSON.stringify(content), note: "Imported from the Replit bot's knowledge file", createdBy: "import-script" });
  await store.audit(target, "import-script", `import-${status}`, `Version ${id}`);
  console.log(`Saved ${status} version ${id} for ${target} (${driver}).`);
  process.exit(0);
}

main().catch((err) => {
  console.error("Import failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
