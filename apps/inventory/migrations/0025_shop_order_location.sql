-- The branch an online order sells from (the website's branch, set in My
-- Store settings; the kernel passes it on the shop token's call). Paid, its
-- stock leaves that branch's warehouse. NULL: the product's own warehouse.
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS location_id UUID;
