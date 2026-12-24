-- Proof of delivery (plan 2026-12-23 §6): who received it, and a photo the
-- driver took at the door. One per parcel; a new one replaces it.
ALTER TABLE parcels ADD COLUMN IF NOT EXISTS received_by TEXT NOT NULL DEFAULT '';
ALTER TABLE parcels ADD COLUMN IF NOT EXISTS proof_sha TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS parcel_proofs (
    parcel_id    UUID PRIMARY KEY REFERENCES parcels(id) ON DELETE CASCADE,
    org_id       UUID NOT NULL,
    content_type TEXT NOT NULL,
    data         BYTEA NOT NULL,
    by_email     TEXT NOT NULL DEFAULT '',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE parcel_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE parcel_proofs FORCE ROW LEVEL SECURITY;
CREATE POLICY parcel_proofs_org_isolation ON parcel_proofs
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
