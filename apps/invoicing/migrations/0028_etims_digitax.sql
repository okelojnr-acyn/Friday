-- DigiTax (2026-11-28): sales filed through a KRA-approved integrator.
-- 'pending' = with DigiTax, not yet confirmed by KRA (never "filed").
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_etims_status_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_etims_status_check
    CHECK (etims_status IN ('unfiled', 'pending', 'submitted', 'failed'));
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_etims_via_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_etims_via_check
    CHECK (etims_via IN ('', 'manual', 'oscu', 'vscu', 'digitax'));
-- DigiTax's id of the document (sale_...): a credit note needs the
-- original sale's, and GET /sales/{id} confirms the outcome.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS etims_provider_ref TEXT NOT NULL DEFAULT '';
-- KRA's check page for the receipt (the QR), and the control unit serial.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS etims_url TEXT NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS etims_serial_no TEXT NOT NULL DEFAULT '';
-- When the background sender next sends or asks about this document.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS etims_next_attempt_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_invoices_etims_due ON invoices (org_id, etims_next_attempt_at)
    WHERE etims_status IN ('unfiled', 'pending');
