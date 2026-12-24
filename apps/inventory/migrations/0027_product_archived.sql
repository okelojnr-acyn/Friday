-- Removing a product (owner 2026-12-25: a duplicate "soda" Guss made): it
-- is archived, never deleted, so the sales and stock moves that point at it
-- stay whole. Archived products leave the product list, the till and Guss.
ALTER TABLE products ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT false;
