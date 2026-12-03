-- Treasury payouts through Flow (web3 app) post their own entries (2026-12-03).
ALTER TABLE journal_entries DROP CONSTRAINT IF EXISTS journal_entries_source_check;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_source_check
    CHECK (source IN ('manual', 'invoicing', 'pos', 'payroll', 'guss', 'inventory', 'claim', 'advance', 'trip', 'petty', 'properties', 'web3'));
