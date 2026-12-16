-- Money in and out that isn't a sale (spend, receive, transfer, the owner's
-- money: source 'money') and suppliers' bills owed until paid (source
-- 'bill'). docs/BOOKS-ROLES-AND-BUSINESSES.md section 1.
ALTER TABLE journal_entries DROP CONSTRAINT IF EXISTS journal_entries_source_check;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_source_check
    CHECK (source IN ('manual', 'invoicing', 'pos', 'payroll', 'guss', 'inventory', 'claim', 'advance', 'trip', 'petty', 'properties', 'web3', 'money', 'bill'));

CREATE TABLE bills (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id             UUID NOT NULL,
    supplier           TEXT NOT NULL,
    reference          TEXT NOT NULL DEFAULT '',
    bill_date          DATE NOT NULL,
    due_date           DATE,
    expense_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
    amount_cents       BIGINT NOT NULL CHECK (amount_cents > 0),
    vat_cents          BIGINT NOT NULL DEFAULT 0 CHECK (vat_cents >= 0),
    paid_cents         BIGINT NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
    memo               TEXT NOT NULL DEFAULT '',
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (paid_cents <= amount_cents)
);
CREATE INDEX idx_bills_owed ON bills(org_id, due_date) WHERE paid_cents < amount_cents;
ALTER TABLE bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE bills FORCE ROW LEVEL SECURITY;
CREATE POLICY bills_org_isolation ON bills
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
