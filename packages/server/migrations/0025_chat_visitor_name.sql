-- Optional first name a shopper types into the chat window (2026-12-24). Saved with the conversation and deleted with it
-- (90 days live, 14 days test). Never used to look up orders or accounts. Additive only; existing rows stay null.
ALTER TABLE chat_conversations ADD COLUMN visitor_name TEXT;
