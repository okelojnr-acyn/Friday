-- What KRA's eTIMS lists for a business that sends straight to KRA (OSCU/
-- VSCU), refreshed daily by the background sender (app/etims_oscu.py):
-- code lists (/selectCodeList), item classes (/selectItemClsList) and the
-- branches KRA knows (/selectBhfList), each kept as KRA sent it; and KRA's
-- notices (/selectNoticeList), one row each, so the owner can read them.
CREATE TABLE etims_kra_lists (
    org_id    UUID NOT NULL,
    kind      TEXT NOT NULL CHECK (kind IN ('codes', 'item_classes', 'branches')),
    data      JSONB NOT NULL DEFAULT '[]',
    synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, kind)
);
ALTER TABLE etims_kra_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE etims_kra_lists FORCE ROW LEVEL SECURITY;
CREATE POLICY etims_kra_lists_org_isolation ON etims_kra_lists
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);

CREATE TABLE etims_notices (
    org_id        UUID NOT NULL,
    notice_no     BIGINT NOT NULL,
    title         TEXT NOT NULL DEFAULT '',
    content       TEXT NOT NULL DEFAULT '',
    detail_url    TEXT NOT NULL DEFAULT '',
    registered_by TEXT NOT NULL DEFAULT '',
    registered_at TEXT NOT NULL DEFAULT '',  -- as KRA sends it, yyyyMMddHHmmss
    received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, notice_no)
);
ALTER TABLE etims_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE etims_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY etims_notices_org_isolation ON etims_notices
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
