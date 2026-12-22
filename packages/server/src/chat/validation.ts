/** Limits carried over from the Replit bot, with the same visitor-facing wording. */
export const MAX_MESSAGES = 16;
export const MAX_CONTENT_CHARS = 1000;

export type ChatRole = "user" | "assistant";
export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export type ValidationResult = { ok: true; messages: ChatMessage[] } | { ok: false; error: string };

export function validateMessages(input: unknown): ValidationResult {
  if (!Array.isArray(input) || input.length === 0) return { ok: false, error: "messages array is required" };
  if (input.length > MAX_MESSAGES) return { ok: false, error: `conversation too long (max ${MAX_MESSAGES} messages)` };
  const messages: ChatMessage[] = [];
  for (const raw of input) {
    const m = raw as { role?: unknown; content?: unknown } | null;
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string" || m.content.trim() === "") {
      return { ok: false, error: "each message needs a role (user/assistant) and content" };
    }
    if (m.content.length > MAX_CONTENT_CHARS) {
      return { ok: false, error: `messages must be under ${MAX_CONTENT_CHARS} characters` };
    }
    messages.push({ role: m.role, content: m.content });
  }
  if (messages.at(-1)?.role !== "user") return { ok: false, error: "last message must be from the user" };
  return { ok: true, messages };
}
