-- Hire bookings from the website: a request for a kind of machine (not a
-- particular one) for a time. Staff Confirm it into a Hire, where the
-- overlap check decides, or Decline it.
CREATE TABLE hire_requests (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id         UUID NOT NULL,
    number         TEXT NOT NULL,
    kind           TEXT NOT NULL,
    -- The package: an Inventory service item (another app, so no FK).
    product_id     UUID,
    from_at        TIMESTAMPTZ NOT NULL,
    to_at          TIMESTAMPTZ NOT NULL,
    people         INTEGER CHECK (people BETWEEN 1 AND 100),
    name           TEXT NOT NULL,
    phone          TEXT NOT NULL DEFAULT '',
    email          TEXT NOT NULL DEFAULT '',
    note           TEXT NOT NULL DEFAULT '',
    terms_accepted BOOLEAN NOT NULL CHECK (terms_accepted),
    status         TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'confirmed', 'declined')),
    hire_id        UUID REFERENCES hires(id) ON DELETE SET NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (to_at > from_at)
);
CREATE INDEX idx_hire_requests_org ON hire_requests(org_id, status, from_at);
ALTER TABLE hire_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE hire_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY hire_requests_org_isolation ON hire_requests
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
