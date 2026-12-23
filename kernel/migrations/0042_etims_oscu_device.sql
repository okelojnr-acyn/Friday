-- What KRA confirmed when the OSCU/VSCU device was initialised
-- (/selectInitOsdcInfo, POST /orgs/etims/initialize). The SDC ID and MRC
-- number belong on eTIMS receipts; the CMC key itself goes to
-- cmc_key_sealed as before.
ALTER TABLE core.org_etims
    ADD COLUMN IF NOT EXISTS device_sdc_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS device_mrc_no TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS device_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS kra_taxpayer_name TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS kra_branch_name TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS device_initialized_at TIMESTAMPTZ;
