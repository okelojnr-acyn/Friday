-- Food ordered on the business's website (docs/PLAN-ONLINE-FOOD-ORDERS.md):
-- a takeaway order with how it's paid ("online": Paystack, reaches the
-- kitchen once paid; "collection": the kitchen at once, the till charges
-- it) and the hash of the customer's tracking token. "" for staff orders.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS web_pay TEXT NOT NULL DEFAULT ''
    CHECK (web_pay IN ('', 'online', 'collection'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS web_token_hash TEXT NOT NULL DEFAULT '';
