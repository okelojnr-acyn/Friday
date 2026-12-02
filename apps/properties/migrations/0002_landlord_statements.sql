-- Landlord statements and commission (agents): whose unit it is and how
-- to reach them, the agent's cut, what a repair cost, and each month's
-- payout to a landlord once it's made.
ALTER TABLE units ADD COLUMN landlord_email TEXT NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN commission_bp INTEGER NOT NULL DEFAULT 0 CHECK (commission_bp BETWEEN 0 AND 10000);
ALTER TABLE requests ADD COLUMN cost_cents BIGINT NOT NULL DEFAULT 0 CHECK (cost_cents >= 0);

CREATE TABLE landlord_payouts (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id        UUID NOT NULL,
    landlord_name TEXT NOT NULL,
    -- The first of the month the payout settles.
    month         DATE NOT NULL,
    amount_cents  BIGINT NOT NULL CHECK (amount_cents >= 0),
    method        TEXT NOT NULL DEFAULT 'bank_transfer',
    paid_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (org_id, landlord_name, month)
);
ALTER TABLE landlord_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE landlord_payouts FORCE ROW LEVEL SECURITY;
CREATE POLICY landlord_payouts_org_isolation ON landlord_payouts
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
