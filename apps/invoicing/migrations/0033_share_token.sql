-- A private link to an invoice or quote for the customer (app/doc_share.py):
-- a random token, NULL until staff share it, cleared to withdraw it.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS share_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_share_token ON invoices (share_token) WHERE share_token IS NOT NULL;
