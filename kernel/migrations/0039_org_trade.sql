-- What the business does (Friday Host's onboarding answer, or set in
-- Apps & integrations): Friday suggests turning off the apps that trade
-- doesn't usually use. '' when not known (businesses from before this).
ALTER TABLE core.orgs ADD COLUMN IF NOT EXISTS trade TEXT NOT NULL DEFAULT '';
