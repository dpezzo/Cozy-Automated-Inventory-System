-- The visitor's IP address, saved with the chat so spam and abuse can be traced (2026-12-30). Deleted with the chat
-- (90 days live, 14 days test). Additive only; existing rows stay null.
ALTER TABLE chat_conversations ADD COLUMN ip_address TEXT;
