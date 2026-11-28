-- Staff brought in by an import (friday_common/importer.py): where they
-- came from, their phone and job title. Shop staff often have no email,
-- so email may be empty and only a real one has to be unique. An
-- imported employee has no Friday login (user_id stays empty).
ALTER TABLE employees ADD COLUMN IF NOT EXISTS external_source TEXT;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS external_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS employees_external ON employees (org_id, external_source, external_id);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';
ALTER TABLE employees ADD COLUMN IF NOT EXISTS job_title TEXT NOT NULL DEFAULT '';
ALTER TABLE employees ALTER COLUMN email SET DEFAULT '';
ALTER TABLE employees ALTER COLUMN user_id SET DEFAULT '';
DROP INDEX IF EXISTS idx_employees_org_email;
CREATE UNIQUE INDEX idx_employees_org_email ON employees (org_id, email) WHERE email <> '';
