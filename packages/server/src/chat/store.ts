import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import type { TokenUsage } from "./pricing";

export interface ExchangeInput {
  conversationId: string;
  target: string;
  origin: string;
  pageUrl: string | null;
  visitorHash: string;
  location?: { country: string | null; region: string | null; city: string | null } | null;
  visitorName?: string | null;
  ip?: string | null;
  model: string | null;
  userMessage: string;
  reply: string;
  suggestContact: boolean;
  usage: TokenUsage | null;
  costUsd: number | null;
}

export interface ContentVersionInput {
  target: string;
  status: "draft" | "published";
  content: string;
  note?: string;
  createdBy: string;
}

/** Everything the chat module needs from the database, kept off the hub's main Repository so chat stays self-contained. */
export interface ChatStore {
  recordExchange(input: ExchangeInput): Promise<void>;
  getPublishedContent(target: string): Promise<{ id: string; content: string } | null>;
  saveContentVersion(input: ContentVersionInput): Promise<string>;
  /** Dollars spent on AI answers since the given time, across every target. */
  spendSince(sinceIso: string): Promise<number>;
  purgeOlderThan(target: string, cutoffIso: string): Promise<number>;
  /**
   * Records a shopper's thumbs up or down on the Nth assistant reply (1 is the first) of one conversation. Only
   * touches a conversation that belongs to the given target; returns false when there is no such reply.
   */
  setFeedback(target: string, conversationId: string, replyNumber: number, rating: "up" | "down"): Promise<boolean>;
  audit(target: string, actor: string, action: string, detail?: string): Promise<void>;
}

const usageOrZero = (u: TokenUsage | null) => ({
  input: (u?.inputTokens ?? 0) + (u?.cacheWriteTokens ?? 0) + (u?.cacheReadTokens ?? 0),
  output: u?.outputTokens ?? 0,
});

export class SqliteChatStore implements ChatStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
  }

  close(): void {
    this.db.close();
  }

  async recordExchange(i: ExchangeInput): Promise<void> {
    const now = new Date().toISOString();
    const existing = this.db.prepare("SELECT target FROM chat_conversations WHERE id = ?").get(i.conversationId) as { target: string } | undefined;
    if (existing && existing.target !== i.target) return; // never write into another target's conversation
    const u = usageOrZero(i.usage);
    this.db.exec("BEGIN");
    try {
      if (!existing) {
        this.db
          .prepare("INSERT INTO chat_conversations (id, target, origin, page_url, visitor_hash, country, region, city, visitor_name, ip_address, started_at, last_message_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(i.conversationId, i.target, i.origin, i.pageUrl, i.visitorHash, i.location?.country ?? null, i.location?.region ?? null, i.location?.city ?? null, i.visitorName ?? null, i.ip ?? null, now, now);
      } else if (i.visitorName) {
        this.db.prepare("UPDATE chat_conversations SET visitor_name = ? WHERE id = ?").run(i.visitorName, i.conversationId);
      }
      this.db
        .prepare("INSERT INTO chat_messages (id, conversation_id, role, content, created_at) VALUES (?,?,?,?,?)")
        .run(randomUUID(), i.conversationId, "user", i.userMessage, now);
      this.db
        .prepare("INSERT INTO chat_messages (id, conversation_id, role, content, created_at) VALUES (?,?,?,?,?)")
        .run(randomUUID(), i.conversationId, "assistant", i.reply, now);
      this.db
        .prepare(
          `UPDATE chat_conversations SET message_count = message_count + 2, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?,
             cost_usd = cost_usd + ?, ended_in_contact = MAX(ended_in_contact, ?), model = COALESCE(?, model), last_message_at = ? WHERE id = ?`,
        )
        .run(u.input, u.output, i.costUsd ?? 0, i.suggestContact ? 1 : 0, i.model, now, i.conversationId);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async getPublishedContent(target: string) {
    const row = this.db
      .prepare("SELECT id, content FROM chat_content_versions WHERE target = ? AND status = 'published' ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(target) as { id: string; content: string } | undefined;
    return row ?? null;
  }

  async saveContentVersion(i: ContentVersionInput): Promise<string> {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO chat_content_versions (id, target, status, content, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(id, i.target, i.status, i.content, i.note ?? null, i.createdBy, new Date().toISOString());
    return id;
  }

  async spendSince(sinceIso: string): Promise<number> {
    const row = this.db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM chat_conversations WHERE last_message_at >= ?").get(sinceIso) as { total: number };
    return Number(row.total);
  }

  async purgeOlderThan(target: string, cutoffIso: string): Promise<number> {
    const result = this.db.prepare("DELETE FROM chat_conversations WHERE target = ? AND last_message_at < ?").run(target, cutoffIso);
    return Number(result.changes);
  }

  async setFeedback(target: string, conversationId: string, replyNumber: number, rating: "up" | "down"): Promise<boolean> {
    const convo = this.db.prepare("SELECT target FROM chat_conversations WHERE id = ?").get(conversationId) as { target: string } | undefined;
    if (!convo || convo.target !== target) return false;
    const replies = this.db
      .prepare("SELECT id FROM chat_messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY created_at, rowid")
      .all(conversationId) as { id: string }[];
    const reply = replies[replyNumber - 1];
    if (!reply) return false;
    this.db.prepare("UPDATE chat_messages SET feedback = ? WHERE id = ?").run(rating, reply.id);
    return true;
  }

  async audit(target: string, actor: string, action: string, detail?: string): Promise<void> {
    this.db
      .prepare("INSERT INTO chat_audit (id, target, actor, action, detail, created_at) VALUES (?,?,?,?,?,?)")
      .run(randomUUID(), target, actor, action, detail ?? null, new Date().toISOString());
  }
}

export class PostgresChatStore implements ChatStore {
  constructor(private readonly pool: Pool) {}

  async recordExchange(i: ExchangeInput): Promise<void> {
    const u = usageOrZero(i.usage);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query<{ target: string }>("SELECT target FROM chat_conversations WHERE id = $1", [i.conversationId]);
      if (existing.rows[0] && existing.rows[0].target !== i.target) {
        await client.query("ROLLBACK");
        return; // never write into another target's conversation
      }
      if (!existing.rows[0]) {
        await client.query("INSERT INTO chat_conversations (id, target, origin, page_url, visitor_hash, country, region, city, visitor_name, ip_address) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [
          i.conversationId, i.target, i.origin, i.pageUrl, i.visitorHash, i.location?.country ?? null, i.location?.region ?? null, i.location?.city ?? null, i.visitorName ?? null, i.ip ?? null,
        ]);
      } else if (i.visitorName) {
        await client.query("UPDATE chat_conversations SET visitor_name = $2 WHERE id = $1", [i.conversationId, i.visitorName]);
      }
      await client.query("INSERT INTO chat_messages (conversation_id, role, content) VALUES ($1,'user',$2), ($1,'assistant',$3)", [i.conversationId, i.userMessage, i.reply]);
      await client.query(
        `UPDATE chat_conversations SET message_count = message_count + 2, input_tokens = input_tokens + $2, output_tokens = output_tokens + $3,
           cost_usd = cost_usd + $4, ended_in_contact = ended_in_contact OR $5, model = COALESCE($6, model), last_message_at = now() WHERE id = $1`,
        [i.conversationId, u.input, u.output, i.costUsd ?? 0, i.suggestContact, i.model],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getPublishedContent(target: string) {
    const r = await this.pool.query<{ id: string; content: string }>(
      "SELECT id, content FROM chat_content_versions WHERE target = $1 AND status = 'published' ORDER BY created_at DESC LIMIT 1",
      [target],
    );
    return r.rows[0] ?? null;
  }

  async saveContentVersion(i: ContentVersionInput): Promise<string> {
    const r = await this.pool.query<{ id: string }>(
      "INSERT INTO chat_content_versions (target, status, content, note, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [i.target, i.status, i.content, i.note ?? null, i.createdBy],
    );
    return r.rows[0]!.id;
  }

  async spendSince(sinceIso: string): Promise<number> {
    const r = await this.pool.query<{ total: string | number }>("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM chat_conversations WHERE last_message_at >= $1", [sinceIso]);
    return Number(r.rows[0]?.total ?? 0);
  }

  async purgeOlderThan(target: string, cutoffIso: string): Promise<number> {
    const r = await this.pool.query("DELETE FROM chat_conversations WHERE target = $1 AND last_message_at < $2", [target, cutoffIso]);
    return r.rowCount ?? 0;
  }

  async setFeedback(target: string, conversationId: string, replyNumber: number, rating: "up" | "down"): Promise<boolean> {
    const replies = await this.pool.query<{ id: string }>(
      `SELECT m.id FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
       WHERE m.conversation_id = $1 AND c.target = $2 AND m.role = 'assistant' ORDER BY m.created_at, m.id`,
      [conversationId, target],
    );
    const reply = replies.rows[replyNumber - 1];
    if (!reply) return false;
    await this.pool.query("UPDATE chat_messages SET feedback = $1 WHERE id = $2", [rating, reply.id]);
    return true;
  }

  async audit(target: string, actor: string, action: string, detail?: string): Promise<void> {
    await this.pool.query("INSERT INTO chat_audit (target, actor, action, detail) VALUES ($1,$2,$3,$4)", [target, actor, action, detail ?? null]);
  }
}
