-- New businesses start NOT VAT-registered (owner, 2026-12-22): most small
-- shops are under the VAT threshold, and a first sale should not charge 16%.
-- Bigger businesses turn it on in Business settings > Tax (it then asks for
-- the KRA PIN). Only the column default changes: existing orgs keep what
-- they have, including '{}' rows that still read as the old default.
ALTER TABLE core.orgs ALTER COLUMN tax_profile SET DEFAULT '{"vat_registered": false}'::jsonb;
