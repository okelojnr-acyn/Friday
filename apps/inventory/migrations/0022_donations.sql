-- Donations from the business's website: a shop order with no lines and
-- fulfilment "donation", paid through the same Paystack checkout.
ALTER TABLE shop_orders DROP CONSTRAINT IF EXISTS shop_orders_fulfilment_check;
ALTER TABLE shop_orders ADD CONSTRAINT shop_orders_fulfilment_check
    CHECK (fulfilment IN ('pickup', 'delivery', 'donation'));
