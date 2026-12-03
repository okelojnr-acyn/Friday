-- "Pay with USDC" at the till through Flow (2026-12-03). The sale waits as
-- pending on a Flow payment request; these remember which one, and what
-- the payer was asked: the exact stablecoin amount (Flow's tagged amount),
-- currency, network, and the KES-per-coin rate used, for the receipt's
-- payment line and the books.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS flow_request_id text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS flow_amount text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS flow_currency text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS flow_network text NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS flow_rate text NOT NULL DEFAULT '';

-- A payment of "flow" (USDC through Flow) is allowed alongside the rest.
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check
    CHECK (method IN ('cash', 'card', 'pos', 'bank_transfer', 'refund', 'pesapal', 'mpesa', 'other', 'flow'));
