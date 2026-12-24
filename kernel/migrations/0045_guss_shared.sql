-- Shared Guss (owner 2026-12-24): a business on Friday Cloud uses Friday
-- Host's one Guss bot instead of its own; its key acts only for these.
ALTER TABLE core.guss_service ADD COLUMN IF NOT EXISTS shared BOOLEAN NOT NULL DEFAULT false;
