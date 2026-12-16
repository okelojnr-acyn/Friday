-- My Store, several stores (owner, 2026-12-16): each website (its shop key)
-- sells from one branch, whose stock its orders take; each branch has its
-- own phone and opening hours, which its website shows.
ALTER TABLE core.shop_keys ADD COLUMN IF NOT EXISTS location_id UUID REFERENCES core.locations(id) ON DELETE SET NULL;
ALTER TABLE core.locations ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';
ALTER TABLE core.locations ADD COLUMN IF NOT EXISTS hours TEXT NOT NULL DEFAULT '';
