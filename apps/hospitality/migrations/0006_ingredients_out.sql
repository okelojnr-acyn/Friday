-- Ingredients that ran out in Inventory (inventory.stock.out / .back): the
-- website menu leaves out dishes that need one (plan 2026-12-23 §4).
CREATE TABLE IF NOT EXISTS ingredients_out (
    org_id     UUID NOT NULL,
    product_id UUID NOT NULL,
    since      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, product_id)
);
ALTER TABLE ingredients_out ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingredients_out FORCE ROW LEVEL SECURITY;
CREATE POLICY ingredients_out_org_isolation ON ingredients_out
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
