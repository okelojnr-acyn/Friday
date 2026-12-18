-- The notice a website food order sends its staff (bell and Guss), made
-- when it's placed: sent then when it's paid at collection, and once
-- Paystack confirms when it's paid online (an abandoned one tells nobody).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS web_notice JSONB NOT NULL DEFAULT '{}';
