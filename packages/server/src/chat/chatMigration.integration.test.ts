import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// vite can't resolve the node:sqlite builtin by itself, so hand it the real module through Node's own loader.
vi.mock("node:sqlite", async () => {
  const { createRequire } = await import("node:module");
  return createRequire(__filename)("node:sqlite");
});

import { runSqliteMigrations } from "../db/sqliteMigrate";

let tmp: string;
let dbPath: string;

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "chat-migration-"));
  dbPath = path.join(tmp, "app.db");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const tables = () => {
  const db = new DatabaseSync(dbPath);
  try {
    return (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
  } finally {
    db.close();
  }
};

describe("chat module migration (SQLite)", () => {
  it("creates the four chat tables and is safe to run twice", () => {
    runSqliteMigrations(dbPath);
    const first = tables();
    for (const t of ["chat_conversations", "chat_messages", "chat_content_versions", "chat_audit"]) expect(first).toContain(t);
    runSqliteMigrations(dbPath);
    expect(tables()).toEqual(first);
  });

  it("removes a conversation's messages when the conversation is deleted", () => {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA foreign_keys = ON;");
      db.prepare("INSERT INTO chat_conversations (id, target, origin) VALUES ('c1','alpine-dev','https://dev.alpinedryers.com')").run();
      db.prepare("INSERT INTO chat_messages (id, conversation_id, role, content) VALUES ('m1','c1','user','hi')").run();
      db.prepare("DELETE FROM chat_conversations WHERE id='c1'").run();
      const left = db.prepare("SELECT COUNT(*) AS n FROM chat_messages").get() as { n: number };
      expect(left.n).toBe(0);
    } finally {
      db.close();
    }
  });
});
