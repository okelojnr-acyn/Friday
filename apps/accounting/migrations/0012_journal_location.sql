-- Per-store books (plan 12 / FRIDAY-ORG-MODEL step 5): the store a sale or its
-- cost of goods was made in, from the event's location_id (NULL = not set:
-- manual entries, Guss sales, tills nobody placed).
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS location_id UUID;
CREATE INDEX IF NOT EXISTS idx_journal_entries_location ON journal_entries (org_id, location_id) WHERE location_id IS NOT NULL;
