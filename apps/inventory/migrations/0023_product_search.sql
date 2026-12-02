-- Products at scale (docs/PRODUCTS-AT-SCALE-PLAN.md, step 1): paged
-- browsing in name order, and a reliable "changed since" for the till's
-- local catalogue.
--
-- No pg_trgm: a Friday update runs this as each app's own login, which may
-- not be allowed to create extensions, and a failed migration rolls the whole
-- update back. Searching within one org's products (thousands, not millions)
-- through the org index is fast enough.
CREATE INDEX IF NOT EXISTS idx_products_org_name ON products (org_id, lower(name), id);
CREATE INDEX IF NOT EXISTS idx_products_org_sku ON products (org_id, sku) WHERE sku <> '';
CREATE INDEX IF NOT EXISTS idx_products_org_updated ON products (org_id, updated_at, id);

-- Every change to a product (stock included) moves updated_at, whoever
-- writes it, so a till that syncs "changed since" never misses one.
CREATE OR REPLACE FUNCTION products_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS products_touch ON products;
CREATE TRIGGER products_touch BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION products_touch();
