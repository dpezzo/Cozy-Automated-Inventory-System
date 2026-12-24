-- Chat location (2026-12-24): where a chat came from, as country / region / city only. Looked up from the visitor's
-- IP address when the chat starts; the IP itself is never saved. Additive only, existing rows stay null.
ALTER TABLE chat_conversations ADD COLUMN country TEXT;
ALTER TABLE chat_conversations ADD COLUMN region TEXT;
ALTER TABLE chat_conversations ADD COLUMN city TEXT;
