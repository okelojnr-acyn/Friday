-- Fleets for hire (docs/PROPERTIES-AND-HIRE-PLAN.md section 2): what
-- kind of machine it is (jetskis and boats count engine hours in the
-- odometer column), and each time it goes out to a customer.
ALTER TABLE vehicles ADD COLUMN kind TEXT NOT NULL DEFAULT 'car'
    CHECK (kind IN ('car', 'van', 'truck', 'motorbike', 'bicycle', 'jetski', 'boat', 'other'));

CREATE TABLE hires (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id           UUID NOT NULL,
    vehicle_id       UUID NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
    customer_name    TEXT NOT NULL,
    customer_phone   TEXT NOT NULL DEFAULT '',
    crm_contact_id   UUID,
    -- The package: an Inventory service item (another app, so no FK).
    product_id       UUID,
    out_at           TIMESTAMPTZ NOT NULL,
    due_back_at      TIMESTAMPTZ NOT NULL,
    returned_at      TIMESTAMPTZ,
    deposit_cents    BIGINT NOT NULL DEFAULT 0 CHECK (deposit_cents >= 0),
    deposit_returned BOOLEAN NOT NULL DEFAULT false,
    terms_accepted   BOOLEAN NOT NULL CHECK (terms_accepted),
    status           TEXT NOT NULL DEFAULT 'out' CHECK (status IN ('out', 'booked', 'returned', 'cancelled')),
    sale_ref         TEXT NOT NULL DEFAULT '',
    meter_out        INTEGER NOT NULL DEFAULT 0,
    meter_back       INTEGER,
    note             TEXT NOT NULL DEFAULT '',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (due_back_at > out_at)
);
CREATE INDEX idx_hires_vehicle ON hires(vehicle_id, status);
CREATE INDEX idx_hires_org_out ON hires(org_id, out_at DESC);
ALTER TABLE hires ENABLE ROW LEVEL SECURITY;
ALTER TABLE hires FORCE ROW LEVEL SECURITY;
CREATE POLICY hires_org_isolation ON hires
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
