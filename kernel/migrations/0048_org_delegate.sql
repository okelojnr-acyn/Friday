-- A named delegate who approves requests when nobody in the reporting line
-- (or the function holder at the requester's location) may. core.orgs
-- settings stay with the business, so a delegate outlasts any one person.

ALTER TABLE core.orgs
    ADD COLUMN IF NOT EXISTS delegate JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN core.orgs.delegate IS '{"user_id": "...", "name": "...", "email": "..."} - the named delegate for request routing';
