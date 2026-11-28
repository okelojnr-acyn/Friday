-- A sealed CMC key lives in its own column, and cmc_key is left empty.
-- A kernel from before sealing (0030) reads only cmc_key: rolled back
-- (a failed update swaps the old containers in), it sees no key and
-- refuses to send, instead of sending the sealed text to KRA as the key.
ALTER TABLE core.org_etims ADD COLUMN IF NOT EXISTS cmc_key_sealed TEXT NOT NULL DEFAULT '';
UPDATE core.org_etims SET cmc_key_sealed = cmc_key, cmc_key = ''
 WHERE cmc_key LIKE '{%"sealed"%';
