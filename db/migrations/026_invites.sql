-- Invite email per user (Settings > Users): when the welcome email last went out, or why the last attempt failed
-- (a short fixed text, never the email provider's message). Nothing existing is changed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS invite_sent_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS invite_error text;
