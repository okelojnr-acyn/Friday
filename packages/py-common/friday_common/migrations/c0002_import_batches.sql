-- The rows an import batch created (friday_common/importer.py), so the
-- batch can be undone: DELETE /import/batches/{id} removes them unless
-- they've been used since. Rows a batch only updated aren't listed.
CREATE TABLE IF NOT EXISTS import_batch_rows (
    org_id      UUID NOT NULL,
    batch_id    UUID NOT NULL,
    entity      TEXT NOT NULL,
    row_id      UUID NOT NULL,
    external_id TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, batch_id, entity, row_id)
);
ALTER TABLE import_batch_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_batch_rows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS import_batch_rows_org_isolation ON import_batch_rows;
CREATE POLICY import_batch_rows_org_isolation ON import_batch_rows
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
