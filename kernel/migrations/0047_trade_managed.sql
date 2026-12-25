-- One business type, set in Friday Host (owner 2026-12-25,
-- system/dev/PLAN-BUSINESS-TYPE.md): once Friday Host sends the type, Friday's
-- own settings show it read-only and refuse to change it.
ALTER TABLE core.orgs ADD COLUMN IF NOT EXISTS trade_managed BOOLEAN NOT NULL DEFAULT false;
