-- Who sees which machine (role audit 2026-12-03): a vehicle can belong to
-- a store (kernel location) and be assigned to a person by email. Drivers
-- and hire attendants then see theirs and their store's, not the whole fleet.
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS location_id UUID;
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS driver_email TEXT NOT NULL DEFAULT '';
