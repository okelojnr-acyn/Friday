-- Sample data in a trial business (docs/PLAN-TRIAL-SAMPLE-DATA.md).
-- sample_data: one row while a business has samples ('seeding' while the
-- seed runs, so two clicks can't seed twice). sample_rows: every row the
-- seed made, by table and primary key, so "Remove sample data" deletes
-- exactly those and never the business's own records.
CREATE TABLE IF NOT EXISTS core.sample_data (
    org_id     UUID PRIMARY KEY REFERENCES core.orgs(id) ON DELETE CASCADE,
    state      TEXT NOT NULL CHECK (state IN ('seeding', 'on')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core.sample_rows (
    org_id     UUID NOT NULL REFERENCES core.orgs(id) ON DELETE CASCADE,
    table_name TEXT NOT NULL,   -- schema.table
    row_key    TEXT NOT NULL,   -- ROW(primary key columns)::text
    PRIMARY KEY (org_id, table_name, row_key)
);
