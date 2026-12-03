-- Money that arrived in the Flow wallet without a sale or invoice behind it,
-- once the business says what it was (2026-12-03): kind 'deposit', its
-- Flow tx id in external_id, booked once.
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_kind_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_kind_check CHECK (kind IN ('payout', 'credit_transfer', 'deposit'));
CREATE UNIQUE INDEX IF NOT EXISTS transactions_deposit_once ON transactions (org_id, external_id) WHERE kind = 'deposit';
