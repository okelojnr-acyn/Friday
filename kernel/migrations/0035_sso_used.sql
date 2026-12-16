-- Friday Host's "Open Friday" link carries a short-lived token with an
-- id (jti). /auth/sso trades it for a Friday session once: the id is
-- kept here until the token expires, so a copied or logged link can't
-- be traded again.
CREATE TABLE core.sso_used (
    jti         TEXT PRIMARY KEY,
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
