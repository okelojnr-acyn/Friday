-- Rent and deposits for a lease in the Properties app (apps/properties):
-- source 'properties', source_ref the lease's id.
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_source_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_source_check
    CHECK (source IN ('manual', 'crm', 'pos', 'credit_note', 'quote', 'shop', 'properties'));
CREATE INDEX IF NOT EXISTS idx_invoices_source_ref ON invoices (org_id, source, source_ref);
