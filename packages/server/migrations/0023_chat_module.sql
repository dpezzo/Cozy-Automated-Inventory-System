-- Website chat bot module (T30, 2026-12-22). Additive only: new tables, nothing existing is changed.
-- "target" is one of alpine-live, alpine-dev, cozy-live, cozy-dev and comes from the website the chat
-- was sent from (see src/chat/targets.ts), never from the visitor.
CREATE TABLE IF NOT EXISTS chat_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target TEXT NOT NULL,
  origin TEXT NOT NULL,
  page_url TEXT,
  visitor_hash TEXT,
  model TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  ended_in_contact BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_conversations_target_time ON chat_conversations (target, last_message_at);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  feedback TEXT,
  flagged BOOLEAN NOT NULL DEFAULT FALSE,
  flag_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation ON chat_messages (conversation_id, created_at);

-- The bot's editable content (FAQs, approved answers, data sheet, competitor wording), saved as drafts and
-- published versions per target so any published version can be restored.
CREATE TABLE IF NOT EXISTS chat_content_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target TEXT NOT NULL,
  status TEXT NOT NULL,
  content TEXT NOT NULL,
  note TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_content_versions_target ON chat_content_versions (target, status, created_at);

CREATE TABLE IF NOT EXISTS chat_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_audit_target_time ON chat_audit (target, created_at);
