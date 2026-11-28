-- Fiat payouts through the business's own Paystack (Transfers): where a
-- person is paid (their M-Pesa number or a bank account) and the Paystack
-- recipient made from it once (recipient_for: the details it was made for,
-- so a change makes a new one). A payroll line or claim keeps its transfer
-- reference, the attempt it's on (a failed transfer is tried again under a
-- new reference) and why the last one failed.
ALTER TABLE employees
    ADD COLUMN IF NOT EXISTS payout_kind TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS payout_number TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS payout_bank_code TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS paystack_recipient_code TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS paystack_recipient_for TEXT NOT NULL DEFAULT '';
ALTER TABLE payroll_lines
    ADD COLUMN IF NOT EXISTS payout_attempt INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS payout_error TEXT NOT NULL DEFAULT '';
ALTER TABLE expense_claims
    ADD COLUMN IF NOT EXISTS payout_attempt INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS payout_error TEXT NOT NULL DEFAULT '';
-- A claim paid through Paystack is 'processing' until Paystack says.
ALTER TABLE expense_claims DROP CONSTRAINT IF EXISTS expense_claims_status_check;
ALTER TABLE expense_claims ADD CONSTRAINT expense_claims_status_check
    CHECK (status IN ('submitted', 'approved', 'rejected', 'paid', 'withdrawn', 'processing'));
