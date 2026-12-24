-- A Telegram link that lasts only as long as the Friday sign-in that made
-- it (2026-12-24, demo users on Guss): the session id, "" for a lasting link.
ALTER TABLE core.guss_web_codes ADD COLUMN IF NOT EXISTS sid TEXT NOT NULL DEFAULT '';
ALTER TABLE core.guss_links ADD COLUMN IF NOT EXISTS sid TEXT NOT NULL DEFAULT '';
