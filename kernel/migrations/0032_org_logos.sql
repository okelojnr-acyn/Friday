-- The business's logo, uploaded on Store settings (PNG, JPEG or WebP, up
-- to 2 MB) and served publicly at /public/logos/{org}?v=<sha>, the
-- logo_url GET /public/storefront hands the website.
CREATE TABLE IF NOT EXISTS core.org_logos (
    org_id       UUID PRIMARY KEY REFERENCES core.orgs(id) ON DELETE CASCADE,
    content_type TEXT NOT NULL,
    data         BYTEA NOT NULL,
    sha          TEXT NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
