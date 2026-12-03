-- Jobs for a till (devices round, step 5): Guss on Telegram (or a manager
-- in Friday) asks a till to print a receipt, print a note or open its
-- drawer; the till that's open on that PC picks the job up and does it with
-- its own devices. A Telegram bot can't reach a PC's USB devices itself.
CREATE TABLE till_jobs (
    id          UUID PRIMARY KEY,
    org_id      UUID NOT NULL,
    register_id UUID NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('print_receipt', 'print_text', 'open_drawer')),
    payload     JSONB NOT NULL DEFAULT '{}',
    status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'done', 'failed')),
    error       TEXT NOT NULL DEFAULT '',
    created_by  TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL,
    done_at     TIMESTAMPTZ
);
CREATE INDEX idx_till_jobs_open ON till_jobs (org_id, register_id, created_at) WHERE status = 'new';
ALTER TABLE till_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE till_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY till_jobs_org_isolation ON till_jobs
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
