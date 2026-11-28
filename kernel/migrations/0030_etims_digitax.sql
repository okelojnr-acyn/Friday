-- DigiTax (owner, 2026-11-28): a KRA-approved eTIMS integrator files a
-- business's sales for it. One DigiTax API key per business; the key
-- decides the business, whose id DigiTax returns from GET /etims-info.
-- The key and webhook secret are credentials like cmc_key: stored, never
-- sent back to a browser.
--
-- managed_by: who set it up. 'business' (an owner pasted the key),
-- 'platform' (Friday Host staff, `kernel etims-digitax`), 'partner'
-- (reserved: automatic onboarding through a DigiTax partner account,
-- once DigiTax offers an API for it; nothing writes it yet).
ALTER TABLE core.org_etims DROP CONSTRAINT IF EXISTS org_etims_mode_check;
ALTER TABLE core.org_etims ADD CONSTRAINT org_etims_mode_check CHECK (mode IN ('oscu', 'vscu', 'digitax'));
ALTER TABLE core.org_etims ADD COLUMN IF NOT EXISTS digitax_api_key TEXT NOT NULL DEFAULT '';
ALTER TABLE core.org_etims ADD COLUMN IF NOT EXISTS digitax_webhook_secret TEXT NOT NULL DEFAULT '';
ALTER TABLE core.org_etims ADD COLUMN IF NOT EXISTS digitax_business_id TEXT NOT NULL DEFAULT '';
ALTER TABLE core.org_etims ADD COLUMN IF NOT EXISTS managed_by TEXT NOT NULL DEFAULT 'business'
    CHECK (managed_by IN ('business', 'platform', 'partner'));

-- Who changed how this business files with KRA, and what (never a key).
CREATE TABLE IF NOT EXISTS core.org_etims_log (
    id      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id  UUID NOT NULL REFERENCES core.orgs(id) ON DELETE CASCADE,
    at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor   TEXT NOT NULL,
    change  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_org_etims_log_org ON core.org_etims_log (org_id, at);
