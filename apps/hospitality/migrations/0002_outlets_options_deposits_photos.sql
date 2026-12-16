-- Outlets (a hotel's restaurant, bar, pool bar: each table belongs to one,
-- and a dish may have its own price there or not be sold there), priced
-- add-ons, a stay's deposit, and photos for dishes and rooms.

ALTER TABLE dining_tables ADD COLUMN outlet TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN outlet TEXT NOT NULL DEFAULT '';
-- {"Bar": 35000, "Pool": null}: a price per outlet; null = not sold there.
ALTER TABLE menu_items ADD COLUMN outlet_prices JSONB NOT NULL DEFAULT '{}';
-- [{"name": "Extra cheese", "price_cents": 10000}]
ALTER TABLE menu_items ADD COLUMN options JSONB NOT NULL DEFAULT '[]';
ALTER TABLE order_lines ADD COLUMN options JSONB NOT NULL DEFAULT '[]';

ALTER TABLE bookings ADD COLUMN deposit_paid_cents BIGINT NOT NULL DEFAULT 0 CHECK (deposit_paid_cents >= 0);
ALTER TABLE bookings ADD COLUMN deposit_invoice TEXT NOT NULL DEFAULT '';

-- Photos in the database like Properties' unit photos: backed up with everything else.
CREATE TABLE photos (
    owner_kind   TEXT NOT NULL CHECK (owner_kind IN ('dish', 'room')),
    owner_id     UUID NOT NULL,
    n            INTEGER NOT NULL CHECK (n > 0),
    org_id       UUID NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/webp', 'image/jpeg', 'image/png')),
    data         BYTEA NOT NULL,
    sha          TEXT NOT NULL,
    PRIMARY KEY (owner_kind, owner_id, n)
);
CREATE INDEX idx_photos_org ON photos(org_id);
ALTER TABLE photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE photos FORCE ROW LEVEL SECURITY;
CREATE POLICY photos_org_isolation ON photos
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
