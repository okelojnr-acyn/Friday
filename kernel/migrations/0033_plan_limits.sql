-- Friday Cloud's plan: one store and up to 10 staff on the shared box
-- (`kernel limits`). 0 = no cap: an own server, or Friday Host itself.
ALTER TABLE core.orgs ADD COLUMN IF NOT EXISTS max_stores INTEGER NOT NULL DEFAULT 0 CHECK (max_stores >= 0);
ALTER TABLE core.orgs ADD COLUMN IF NOT EXISTS max_staff INTEGER NOT NULL DEFAULT 0 CHECK (max_staff >= 0);
