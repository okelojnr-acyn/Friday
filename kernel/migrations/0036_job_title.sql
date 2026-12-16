-- A person's job title in this business ("Head chef", "Front desk",
-- "Caretaker"): what they're called; their role and jobs say what they can do.
ALTER TABLE core.memberships ADD COLUMN IF NOT EXISTS title TEXT NOT NULL DEFAULT '';
