-- Properties (docs/PROPERTIES-AND-HIRE-PLAN.md section 1): buildings,
-- their units, who rents them, and viewing and repair requests. Rent
-- itself is Invoicing's (a monthly recurring invoice per lease).

CREATE TABLE properties (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id     UUID NOT NULL,
    name       TEXT NOT NULL,
    area       TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_properties_org ON properties(org_id);

CREATE TABLE units (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id        UUID NOT NULL,
    property_id   UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
    label         TEXT NOT NULL,
    kind          TEXT NOT NULL DEFAULT 'rent' CHECK (kind IN ('rent', 'sale')),
    bedrooms      INTEGER NOT NULL DEFAULT 0 CHECK (bedrooms >= 0),
    bathrooms     INTEGER NOT NULL DEFAULT 0 CHECK (bathrooms >= 0),
    size_m2       INTEGER CHECK (size_m2 > 0),
    rent_cents    BIGINT NOT NULL DEFAULT 0 CHECK (rent_cents >= 0),
    deposit_cents BIGINT NOT NULL DEFAULT 0 CHECK (deposit_cents >= 0),
    status        TEXT NOT NULL DEFAULT 'vacant' CHECK (status IN ('vacant', 'let', 'notice')),
    -- "Show on website": a vacant, listed unit is in GET /public/listings.
    listed        BOOLEAN NOT NULL DEFAULT false,
    tags          TEXT[] NOT NULL DEFAULT '{}',
    description   TEXT NOT NULL DEFAULT '',
    -- An agent's: whose unit it is. Statements and commission come later.
    landlord_name TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_units_org ON units(org_id, property_id);

-- Photos kept in the database like product photos (inventory 0010):
-- backed up with everything else. A 360 photo is a flagged photo.
CREATE TABLE unit_photos (
    unit_id      UUID NOT NULL REFERENCES units(id) ON DELETE CASCADE,
    n            INTEGER NOT NULL CHECK (n > 0),
    org_id       UUID NOT NULL,
    is_360       BOOLEAN NOT NULL DEFAULT false,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/webp', 'image/jpeg', 'image/png')),
    data         BYTEA NOT NULL,
    sha          TEXT NOT NULL,
    PRIMARY KEY (unit_id, n)
);

CREATE TABLE leases (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id        UUID NOT NULL,
    unit_id       UUID NOT NULL REFERENCES units(id) ON DELETE CASCADE,
    tenant_name   TEXT NOT NULL,
    tenant_phone  TEXT NOT NULL DEFAULT '',
    tenant_email  TEXT NOT NULL DEFAULT '',
    start_on      DATE NOT NULL,
    -- Set when notice is given; ended_at once it has ended.
    end_on        DATE,
    rent_cents    BIGINT NOT NULL CHECK (rent_cents >= 0),
    deposit_cents BIGINT NOT NULL DEFAULT 0 CHECK (deposit_cents >= 0),
    due_day       INTEGER NOT NULL DEFAULT 1 CHECK (due_day BETWEEN 1 AND 28),
    ended_at      TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One running lease per unit: letting twice (a retried tap) can't make two.
CREATE UNIQUE INDEX uq_leases_open ON leases(unit_id) WHERE ended_at IS NULL;
CREATE INDEX idx_leases_org ON leases(org_id);

CREATE TABLE requests (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id     UUID NOT NULL,
    unit_id    UUID REFERENCES units(id) ON DELETE SET NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('viewing', 'repair')),
    name       TEXT NOT NULL,
    phone      TEXT NOT NULL DEFAULT '',
    email      TEXT NOT NULL DEFAULT '',
    wanted_at  TIMESTAMPTZ,
    note       TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'booked', 'done')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_requests_org ON requests(org_id, status);

ALTER TABLE properties ENABLE ROW LEVEL SECURITY;
ALTER TABLE properties FORCE ROW LEVEL SECURITY;
CREATE POLICY properties_org_isolation ON properties
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
ALTER TABLE units ENABLE ROW LEVEL SECURITY;
ALTER TABLE units FORCE ROW LEVEL SECURITY;
CREATE POLICY units_org_isolation ON units
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
ALTER TABLE unit_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY unit_photos_org_isolation ON unit_photos
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
ALTER TABLE leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE leases FORCE ROW LEVEL SECURITY;
CREATE POLICY leases_org_isolation ON leases
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
ALTER TABLE requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE requests FORCE ROW LEVEL SECURITY;
CREATE POLICY requests_org_isolation ON requests
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
