import { DatabaseSync } from "node:sqlite";
import type { Pool } from "pg";

/**
 * Read and edit access to chat data for the admin screens. Every method takes a target and only ever touches rows
 * of that target, so an Alpine dev screen can never show or change Cozy live data.
 */
export interface ConversationSummary {
  id: string;
  target: string;
  origin: string;
  pageUrl: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  /** Short code for the visitor (the first 6 characters of the scrambled IP), so repeat visitors can be spotted. */
  visitor: string | null;
  /** First name the shopper chose to type into the chat window (not checked, display only). */
  visitorName: string | null;
  /** The visitor's IP address (saved with the chat, deleted with it). Null for chats saved before 2026-12-30. */
  ip: string | null;
  model: string | null;
  messageCount: number;
  costUsd: number;
  endedInContact: boolean;
  startedAt: string;
  lastMessageAt: string;
  firstQuestion: string | null;
  flaggedCount: number;
}

export interface MessageRow {
  id: string;
  role: string;
  content: string;
  feedback: string | null;
  flagged: boolean;
  flagNote: string | null;
  createdAt: string;
}

export interface ConversationQuery {
  search?: string;
  flaggedOnly?: boolean;
  contactOnly?: boolean;
  limit: number;
  offset: number;
}

export interface TargetStats {
  conversations: number;
  messages: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  contactCount: number;
  flaggedCount: number;
}

export interface VersionRow {
  id: string;
  status: string;
  note: string | null;
  createdBy: string;
  createdAt: string;
}

export interface VersionWithContent extends VersionRow {
  content: string;
}

export interface AuditRow {
  id: string;
  actor: string;
  action: string;
  detail: string | null;
  createdAt: string;
}

export interface ChatAdminStore {
  listConversations(target: string, q: ConversationQuery): Promise<{ rows: ConversationSummary[]; total: number }>;
  getConversation(target: string, id: string): Promise<{ conversation: ConversationSummary; messages: MessageRow[] } | null>;
  flagMessage(target: string, messageId: string, flagged: boolean, note: string | null): Promise<boolean>;
  deleteConversation(target: string, id: string): Promise<boolean>;
  stats(target: string, sinceIso: string): Promise<TargetStats>;
  topQuestions(target: string, sinceIso: string, limit: number): Promise<{ question: string; count: number }[]>;
  listVersions(target: string, limit: number): Promise<VersionRow[]>;
  getVersion(target: string, id: string): Promise<VersionWithContent | null>;
  latestDraft(target: string): Promise<VersionWithContent | null>;
  latestPublished(target: string): Promise<VersionWithContent | null>;
  listAudit(target: string, limit: number): Promise<AuditRow[]>;
}

/** Escapes % and _ so a search for "50%" matches the text, not everything. */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const n = (v: unknown) => Number(v ?? 0);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

export class SqliteChatAdminStore implements ChatAdminStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
  }

  close(): void {
    this.db.close();
  }

  private mapConversation(r: Record<string, unknown>): ConversationSummary {
    return {
      id: String(r.id),
      target: String(r.target),
      origin: String(r.origin),
      pageUrl: (r.page_url as string | null) ?? null,
      country: (r.country as string | null) ?? null,
      region: (r.region as string | null) ?? null,
      city: (r.city as string | null) ?? null,
      visitor: r.visitor_hash ? String(r.visitor_hash).slice(0, 6) : null,
      visitorName: (r.visitor_name as string | null) ?? null,
      ip: (r.ip_address as string | null) ?? null,
      model: (r.model as string | null) ?? null,
      messageCount: n(r.message_count),
      costUsd: n(r.cost_usd),
      endedInContact: n(r.ended_in_contact) === 1,
      startedAt: String(r.started_at),
      lastMessageAt: String(r.last_message_at),
      firstQuestion: (r.first_question as string | null) ?? null,
      flaggedCount: n(r.flagged_count),
    };
  }

  private static readonly SUMMARY_SQL = `
    SELECT c.*,
      (SELECT m.content FROM chat_messages m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.created_at, m.rowid LIMIT 1) AS first_question,
      (SELECT COUNT(*) FROM chat_messages m WHERE m.conversation_id = c.id AND m.flagged = 1) AS flagged_count
    FROM chat_conversations c`;

  async listConversations(target: string, q: ConversationQuery) {
    const where: string[] = ["c.target = ?"];
    const args: (string | number)[] = [target];
    if (q.search) {
      where.push("EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id AND m.content LIKE ? ESCAPE '\\')");
      args.push(likePattern(q.search));
    }
    if (q.contactOnly) where.push("c.ended_in_contact = 1");
    if (q.flaggedOnly) where.push("EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id AND m.flagged = 1)");
    const clause = where.join(" AND ");
    const total = n((this.db.prepare(`SELECT COUNT(*) AS total FROM chat_conversations c WHERE ${clause}`).get(...args) as { total: number }).total);
    const rows = this.db
      .prepare(`${SqliteChatAdminStore.SUMMARY_SQL} WHERE ${clause} ORDER BY c.last_message_at DESC LIMIT ? OFFSET ?`)
      .all(...args, q.limit, q.offset) as Record<string, unknown>[];
    return { rows: rows.map((r) => this.mapConversation(r)), total };
  }

  async getConversation(target: string, id: string) {
    const row = this.db.prepare(`${SqliteChatAdminStore.SUMMARY_SQL} WHERE c.id = ? AND c.target = ?`).get(id, target) as Record<string, unknown> | undefined;
    if (!row) return null;
    const msgs = this.db
      .prepare("SELECT id, role, content, feedback, flagged, flag_note, created_at FROM chat_messages WHERE conversation_id = ? ORDER BY created_at, rowid")
      .all(id) as Record<string, unknown>[];
    return {
      conversation: this.mapConversation(row),
      messages: msgs.map((m) => ({
        id: String(m.id),
        role: String(m.role),
        content: String(m.content),
        feedback: (m.feedback as string | null) ?? null,
        flagged: n(m.flagged) === 1,
        flagNote: (m.flag_note as string | null) ?? null,
        createdAt: String(m.created_at),
      })),
    };
  }

  async flagMessage(target: string, messageId: string, flagged: boolean, note: string | null) {
    const result = this.db
      .prepare(
        `UPDATE chat_messages SET flagged = ?, flag_note = ? WHERE id = ?
           AND conversation_id IN (SELECT id FROM chat_conversations WHERE target = ?)`,
      )
      .run(flagged ? 1 : 0, flagged ? note : null, messageId, target);
    return Number(result.changes) > 0;
  }

  async deleteConversation(target: string, id: string) {
    return Number(this.db.prepare("DELETE FROM chat_conversations WHERE id = ? AND target = ?").run(id, target).changes) > 0;
  }

  async stats(target: string, sinceIso: string): Promise<TargetStats> {
    const c = this.db
      .prepare(
        `SELECT COUNT(*) AS conversations, COALESCE(SUM(message_count),0) AS messages, COALESCE(SUM(cost_usd),0) AS cost,
           COALESCE(SUM(input_tokens),0) AS inp, COALESCE(SUM(output_tokens),0) AS outp, COALESCE(SUM(ended_in_contact),0) AS contact
         FROM chat_conversations WHERE target = ? AND last_message_at >= ?`,
      )
      .get(target, sinceIso) as Record<string, number>;
    const f = this.db
      .prepare(
        `SELECT COUNT(*) AS flagged FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
         WHERE c.target = ? AND c.last_message_at >= ? AND m.flagged = 1`,
      )
      .get(target, sinceIso) as { flagged: number };
    return {
      conversations: n(c.conversations),
      messages: n(c.messages),
      costUsd: n(c.cost),
      inputTokens: n(c.inp),
      outputTokens: n(c.outp),
      contactCount: n(c.contact),
      flaggedCount: n(f.flagged),
    };
  }

  async topQuestions(target: string, sinceIso: string, limit: number) {
    const rows = this.db
      .prepare(
        `SELECT lower(trim(m.content)) AS q, COUNT(*) AS cnt FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
         WHERE c.target = ? AND c.last_message_at >= ? AND m.role = 'user' GROUP BY q ORDER BY cnt DESC, q LIMIT ?`,
      )
      .all(target, sinceIso, limit) as { q: string; cnt: number }[];
    return rows.map((r) => ({ question: r.q, count: n(r.cnt) }));
  }

  private versionRow(r: Record<string, unknown>): VersionRow {
    return { id: String(r.id), status: String(r.status), note: (r.note as string | null) ?? null, createdBy: String(r.created_by), createdAt: String(r.created_at) };
  }

  async listVersions(target: string, limit: number) {
    const rows = this.db
      .prepare("SELECT id, status, note, created_by, created_at FROM chat_content_versions WHERE target = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(target, limit) as Record<string, unknown>[];
    return rows.map((r) => this.versionRow(r));
  }

  async getVersion(target: string, id: string) {
    const r = this.db.prepare("SELECT * FROM chat_content_versions WHERE id = ? AND target = ?").get(id, target) as Record<string, unknown> | undefined;
    return r ? { ...this.versionRow(r), content: String(r.content) } : null;
  }

  private latest(target: string, status: string) {
    const r = this.db
      .prepare("SELECT * FROM chat_content_versions WHERE target = ? AND status = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(target, status) as Record<string, unknown> | undefined;
    return r ? { ...this.versionRow(r), content: String(r.content) } : null;
  }

  async latestDraft(target: string) {
    return this.latest(target, "draft");
  }

  async latestPublished(target: string) {
    return this.latest(target, "published");
  }

  async listAudit(target: string, limit: number) {
    const rows = this.db
      .prepare("SELECT id, actor, action, detail, created_at FROM chat_audit WHERE target = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(target, limit) as Record<string, unknown>[];
    return rows.map((r) => ({ id: String(r.id), actor: String(r.actor), action: String(r.action), detail: (r.detail as string | null) ?? null, createdAt: String(r.created_at) }));
  }
}

export class PostgresChatAdminStore implements ChatAdminStore {
  constructor(private readonly pool: Pool) {}

  private static readonly SUMMARY_SQL = `
    SELECT c.*,
      (SELECT m.content FROM chat_messages m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.created_at LIMIT 1) AS first_question,
      (SELECT COUNT(*) FROM chat_messages m WHERE m.conversation_id = c.id AND m.flagged) AS flagged_count
    FROM chat_conversations c`;

  private mapConversation(r: Record<string, unknown>): ConversationSummary {
    return {
      id: String(r.id),
      target: String(r.target),
      origin: String(r.origin),
      pageUrl: (r.page_url as string | null) ?? null,
      country: (r.country as string | null) ?? null,
      region: (r.region as string | null) ?? null,
      city: (r.city as string | null) ?? null,
      visitor: r.visitor_hash ? String(r.visitor_hash).slice(0, 6) : null,
      visitorName: (r.visitor_name as string | null) ?? null,
      ip: (r.ip_address as string | null) ?? null,
      model: (r.model as string | null) ?? null,
      messageCount: n(r.message_count),
      costUsd: n(r.cost_usd),
      endedInContact: r.ended_in_contact === true,
      startedAt: iso(r.started_at),
      lastMessageAt: iso(r.last_message_at),
      firstQuestion: (r.first_question as string | null) ?? null,
      flaggedCount: n(r.flagged_count),
    };
  }

  async listConversations(target: string, q: ConversationQuery) {
    const where: string[] = ["c.target = $1"];
    const args: unknown[] = [target];
    if (q.search) {
      args.push(likePattern(q.search));
      where.push(`EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id AND m.content ILIKE $${args.length} ESCAPE '\\')`);
    }
    if (q.contactOnly) where.push("c.ended_in_contact");
    if (q.flaggedOnly) where.push("EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id AND m.flagged)");
    const clause = where.join(" AND ");
    const total = await this.pool.query(`SELECT COUNT(*) AS total FROM chat_conversations c WHERE ${clause}`, args);
    const rows = await this.pool.query(
      `${PostgresChatAdminStore.SUMMARY_SQL} WHERE ${clause} ORDER BY c.last_message_at DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, q.limit, q.offset],
    );
    return { rows: rows.rows.map((r) => this.mapConversation(r)), total: n(total.rows[0]?.total) };
  }

  async getConversation(target: string, id: string) {
    const row = await this.pool.query(`${PostgresChatAdminStore.SUMMARY_SQL} WHERE c.id = $1 AND c.target = $2`, [id, target]);
    if (!row.rows[0]) return null;
    const msgs = await this.pool.query("SELECT id, role, content, feedback, flagged, flag_note, created_at FROM chat_messages WHERE conversation_id = $1 ORDER BY created_at", [id]);
    return {
      conversation: this.mapConversation(row.rows[0]),
      messages: msgs.rows.map((m) => ({
        id: String(m.id),
        role: String(m.role),
        content: String(m.content),
        feedback: (m.feedback as string | null) ?? null,
        flagged: m.flagged === true,
        flagNote: (m.flag_note as string | null) ?? null,
        createdAt: iso(m.created_at),
      })),
    };
  }

  async flagMessage(target: string, messageId: string, flagged: boolean, note: string | null) {
    const r = await this.pool.query(
      `UPDATE chat_messages SET flagged = $1, flag_note = $2 WHERE id = $3
         AND conversation_id IN (SELECT id FROM chat_conversations WHERE target = $4)`,
      [flagged, flagged ? note : null, messageId, target],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async deleteConversation(target: string, id: string) {
    const r = await this.pool.query("DELETE FROM chat_conversations WHERE id = $1 AND target = $2", [id, target]);
    return (r.rowCount ?? 0) > 0;
  }

  async stats(target: string, sinceIso: string): Promise<TargetStats> {
    const c = await this.pool.query(
      `SELECT COUNT(*) AS conversations, COALESCE(SUM(message_count),0) AS messages, COALESCE(SUM(cost_usd),0) AS cost,
         COALESCE(SUM(input_tokens),0) AS inp, COALESCE(SUM(output_tokens),0) AS outp, COUNT(*) FILTER (WHERE ended_in_contact) AS contact
       FROM chat_conversations WHERE target = $1 AND last_message_at >= $2`,
      [target, sinceIso],
    );
    const f = await this.pool.query(
      `SELECT COUNT(*) AS flagged FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
       WHERE c.target = $1 AND c.last_message_at >= $2 AND m.flagged`,
      [target, sinceIso],
    );
    const r = c.rows[0] ?? {};
    return { conversations: n(r.conversations), messages: n(r.messages), costUsd: n(r.cost), inputTokens: n(r.inp), outputTokens: n(r.outp), contactCount: n(r.contact), flaggedCount: n(f.rows[0]?.flagged) };
  }

  async topQuestions(target: string, sinceIso: string, limit: number) {
    const r = await this.pool.query(
      `SELECT lower(trim(m.content)) AS q, COUNT(*) AS cnt FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
       WHERE c.target = $1 AND c.last_message_at >= $2 AND m.role = 'user' GROUP BY q ORDER BY cnt DESC, q LIMIT $3`,
      [target, sinceIso, limit],
    );
    return r.rows.map((x) => ({ question: String(x.q), count: n(x.cnt) }));
  }

  private versionRow(r: Record<string, unknown>): VersionRow {
    return { id: String(r.id), status: String(r.status), note: (r.note as string | null) ?? null, createdBy: String(r.created_by), createdAt: iso(r.created_at) };
  }

  async listVersions(target: string, limit: number) {
    const r = await this.pool.query("SELECT id, status, note, created_by, created_at FROM chat_content_versions WHERE target = $1 ORDER BY created_at DESC LIMIT $2", [target, limit]);
    return r.rows.map((x) => this.versionRow(x));
  }

  async getVersion(target: string, id: string) {
    const r = await this.pool.query("SELECT * FROM chat_content_versions WHERE id = $1 AND target = $2", [id, target]);
    return r.rows[0] ? { ...this.versionRow(r.rows[0]), content: String(r.rows[0].content) } : null;
  }

  private async latest(target: string, status: string) {
    const r = await this.pool.query("SELECT * FROM chat_content_versions WHERE target = $1 AND status = $2 ORDER BY created_at DESC LIMIT 1", [target, status]);
    return r.rows[0] ? { ...this.versionRow(r.rows[0]), content: String(r.rows[0].content) } : null;
  }

  latestDraft(target: string) {
    return this.latest(target, "draft");
  }

  latestPublished(target: string) {
    return this.latest(target, "published");
  }

  async listAudit(target: string, limit: number) {
    const r = await this.pool.query("SELECT id, actor, action, detail, created_at FROM chat_audit WHERE target = $1 ORDER BY created_at DESC LIMIT $2", [target, limit]);
    return r.rows.map((x) => ({ id: String(x.id), actor: String(x.actor), action: String(x.action), detail: (x.detail as string | null) ?? null, createdAt: iso(x.created_at) }));
  }
}
