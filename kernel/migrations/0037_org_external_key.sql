-- Friday Host's id for the business a Friday org belongs to: `kernel
-- bootstrap ... --key=<id>` is then "once per business", so one owner can
-- have several businesses on one Friday (a supermarket and a restaurant)
-- and a retried bootstrap still finds its own.
ALTER TABLE core.orgs ADD COLUMN IF NOT EXISTS external_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orgs_external_key ON core.orgs(external_key) WHERE external_key IS NOT NULL;
