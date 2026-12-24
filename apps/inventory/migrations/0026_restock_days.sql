-- Restock by trade (plan 2026-12-23 §4): how many days the supplier usually
-- takes (used until purchase orders show it), and how many days the product
-- keeps (fresh goods: ordered daily, never more than sells before it spoils).
-- NULL: not set.
ALTER TABLE products ADD COLUMN IF NOT EXISTS lead_time_days INTEGER CHECK (lead_time_days BETWEEN 0 AND 365);
ALTER TABLE products ADD COLUMN IF NOT EXISTS shelf_life_days INTEGER CHECK (shelf_life_days BETWEEN 1 AND 3650);
