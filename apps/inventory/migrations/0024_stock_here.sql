-- Stock at a store (docs/PRODUCTS-AT-SCALE-PLAN.md, step 4): the product
-- list sums the ledger per product for the warehouses at the asked-for
-- locations. This index makes that an index-only scan.
-- Not a stock_levels table kept by a trigger: its backfill can't see rows
-- through FORCE row-level security when the migration runs as the app's
-- own login, and a sum can't drift.
CREATE INDEX IF NOT EXISTS idx_stock_moves_org_wh_product ON stock_moves (org_id, warehouse_id, product_id) INCLUDE (qty_delta);
