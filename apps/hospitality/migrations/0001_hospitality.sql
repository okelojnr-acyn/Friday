-- Hospitality (docs/HOSPITALITY-PLAN.md): restaurants, bars and places
-- to stay. Tables and their open bills, kitchen tickets, the menu (with
-- each dish's ingredients from Inventory), rooms and bookings. Payment,
-- receipts and eTIMS stay with the till (Invoicing); stock with Inventory.

CREATE TABLE dining_tables (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id     UUID NOT NULL,
    name       TEXT NOT NULL,
    -- A floor or part of the place: Inside, Terrace, Bar.
    area       TEXT NOT NULL DEFAULT '',
    seats      INTEGER NOT NULL DEFAULT 4 CHECK (seats BETWEEN 1 AND 100),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_dining_tables_org ON dining_tables(org_id);

CREATE TABLE menu_items (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      UUID NOT NULL,
    name        TEXT NOT NULL,
    category    TEXT NOT NULL DEFAULT '',
    price_cents BIGINT NOT NULL CHECK (price_cents >= 0),
    -- eTIMS tax type; '' is the business's default.
    tax_code    TEXT NOT NULL DEFAULT '',
    -- Where its ticket goes: the kitchen, the bar, or nowhere (a soda).
    station     TEXT NOT NULL DEFAULT 'kitchen' CHECK (station IN ('kitchen', 'bar', 'none')),
    description TEXT NOT NULL DEFAULT '',
    available   BOOLEAN NOT NULL DEFAULT true,
    -- "Show on website": on the menu at GET /public/menu.
    listed      BOOLEAN NOT NULL DEFAULT false,
    -- What one serving uses from Inventory: [{product_id, name, quantity, unit_cost_cents}].
    recipe      JSONB NOT NULL DEFAULT '[]',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_menu_items_org ON menu_items(org_id, category);

CREATE TABLE rooms (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      UUID NOT NULL,
    name        TEXT NOT NULL,
    room_type   TEXT NOT NULL DEFAULT '',
    rate_cents  BIGINT NOT NULL CHECK (rate_cents >= 0),
    sleeps      INTEGER NOT NULL DEFAULT 2 CHECK (sleeps BETWEEN 1 AND 50),
    -- Housekeeping: a room is dirty after a guest leaves until cleaned.
    housekeeping TEXT NOT NULL DEFAULT 'clean' CHECK (housekeeping IN ('clean', 'dirty', 'out_of_order')),
    description TEXT NOT NULL DEFAULT '',
    listed      BOOLEAN NOT NULL DEFAULT false,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_rooms_org ON rooms(org_id);

CREATE TABLE bookings (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id         UUID NOT NULL,
    room_id        UUID NOT NULL REFERENCES rooms(id) ON DELETE RESTRICT,
    guest_name     TEXT NOT NULL,
    phone          TEXT NOT NULL DEFAULT '',
    email          TEXT NOT NULL DEFAULT '',
    guests         INTEGER NOT NULL DEFAULT 1 CHECK (guests BETWEEN 1 AND 50),
    check_in       DATE NOT NULL,
    check_out      DATE NOT NULL,
    rate_cents     BIGINT NOT NULL CHECK (rate_cents >= 0),
    -- requested (from the website, holds the room until confirmed or
    -- cancelled), booked, in_house, checked_out, cancelled.
    status         TEXT NOT NULL DEFAULT 'booked'
                   CHECK (status IN ('requested', 'booked', 'in_house', 'checked_out', 'cancelled')),
    source         TEXT NOT NULL DEFAULT 'desk' CHECK (source IN ('desk', 'website')),
    note           TEXT NOT NULL DEFAULT '',
    -- The till's sale that paid the stay (its invoice number).
    invoice_number TEXT NOT NULL DEFAULT '',
    paid_at        TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (check_out > check_in)
);
CREATE INDEX idx_bookings_room ON bookings(org_id, room_id, check_in);

CREATE TABLE orders (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      UUID NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('table', 'takeaway')),
    table_id    UUID REFERENCES dining_tables(id) ON DELETE SET NULL,
    guests      INTEGER NOT NULL DEFAULT 1 CHECK (guests BETWEEN 1 AND 500),
    label       TEXT NOT NULL DEFAULT '',
    -- open, paid (at the till), charged (to a guest's room), void.
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'charged', 'void')),
    -- Basis points added to the bill as its own line (1000 = 10%).
    service_bp  INTEGER NOT NULL DEFAULT 0 CHECK (service_bp BETWEEN 0 AND 3000),
    booking_id  UUID REFERENCES bookings(id) ON DELETE RESTRICT,
    invoice_number TEXT NOT NULL DEFAULT '',
    void_reason TEXT NOT NULL DEFAULT '',
    opened_by   TEXT NOT NULL DEFAULT '',
    opened_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at   TIMESTAMPTZ
);
CREATE INDEX idx_orders_open ON orders(org_id, status);
CREATE INDEX idx_orders_booking ON orders(booking_id) WHERE booking_id IS NOT NULL;

CREATE TABLE order_lines (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id       UUID NOT NULL,
    order_id     UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    menu_item_id UUID REFERENCES menu_items(id) ON DELETE SET NULL,
    name         TEXT NOT NULL,
    quantity     INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 999),
    price_cents  BIGINT NOT NULL CHECK (price_cents >= 0),
    tax_code     TEXT NOT NULL DEFAULT '',
    station      TEXT NOT NULL DEFAULT 'kitchen',
    -- How the guest wants it: "no onions, well done".
    note         TEXT NOT NULL DEFAULT '',
    -- The dish's recipe when it was ordered (a later menu change doesn't move old stock).
    recipe       JSONB NOT NULL DEFAULT '[]',
    sent_at      TIMESTAMPTZ,
    ready_at     TIMESTAMPTZ,
    voided_at    TIMESTAMPTZ,
    void_reason  TEXT NOT NULL DEFAULT '',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_order_lines_order ON order_lines(order_id);
CREATE INDEX idx_order_lines_kitchen ON order_lines(org_id, sent_at) WHERE ready_at IS NULL AND voided_at IS NULL;

ALTER TABLE dining_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE dining_tables FORCE ROW LEVEL SECURITY;
CREATE POLICY dining_tables_org_isolation ON dining_tables
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_items FORCE ROW LEVEL SECURITY;
CREATE POLICY menu_items_org_isolation ON menu_items
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
ALTER TABLE rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE rooms FORCE ROW LEVEL SECURITY;
CREATE POLICY rooms_org_isolation ON rooms
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
ALTER TABLE bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings FORCE ROW LEVEL SECURITY;
CREATE POLICY bookings_org_isolation ON bookings
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY orders_org_isolation ON orders
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
ALTER TABLE order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY order_lines_org_isolation ON order_lines
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
