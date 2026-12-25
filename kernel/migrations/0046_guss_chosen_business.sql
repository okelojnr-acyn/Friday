-- One Telegram person in several businesses on the shared Guss (owner
-- 2026-12-25): the business they chose with /switch. The newest chosen (else
-- the newest link) is the one Guss works in.
ALTER TABLE core.guss_links ADD COLUMN IF NOT EXISTS chosen_at TIMESTAMPTZ;
