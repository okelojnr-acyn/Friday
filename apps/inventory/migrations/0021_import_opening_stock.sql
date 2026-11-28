-- Bringing a business's data in (Friday Host import jobs): a product's
-- description, and opening stock counted in once per batch, product and
-- store. Its stock move's reference is the key ("import:<batch>:<product>:<warehouse>");
-- an undone one is renamed "import-undone:...", so it no longer counts.
ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS stock_moves_import_once ON stock_moves (org_id, reference) WHERE reference LIKE 'import:%';
