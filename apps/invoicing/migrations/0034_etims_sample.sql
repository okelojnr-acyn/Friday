-- A sample sale or invoice (trial sample data) is never filed with eTIMS:
-- every eTIMS path files only 'unfiled' and 'pending' documents.
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_etims_status_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_etims_status_check
    CHECK (etims_status IN ('unfiled', 'pending', 'submitted', 'failed', 'sample'));
