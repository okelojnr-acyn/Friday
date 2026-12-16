package auth

import (
	"context"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

// SsoExchange (POST /auth/sso): Friday Host's "Open Friday" signs a token
// whose subject is the person's Friday Host account, not their Friday
// user, so anything that stores "who" (Guss links, POS PINs) pointed at
// nobody. Friday's /sso page trades it here for a session as the Friday
// member with the same email, with their Friday role.
func (h *Handlers) SsoExchange(w http.ResponseWriter, r *http.Request) {
	c, ok := FromContext(r.Context())
	if !ok || c.Via != "" {
		writeError(w, http.StatusUnauthorized, "sign in again from Friday Host")
		return
	}
	var userID, email, role string
	err := h.Pool.QueryRow(r.Context(), `
		SELECT u.id::text, u.email, m.role FROM core.memberships m JOIN core.users u ON u.id = m.user_id
		WHERE m.org_id::text = $1 AND (u.id::text = $2 OR lower(u.email) = lower($3))
		ORDER BY (u.id::text = $2) DESC LIMIT 1`, c.OrgID, c.Subject, c.Email).Scan(&userID, &email, &role)
	if errors.Is(err, pgx.ErrNoRows) {
		// No auto-create: a removed member's unexpired token would bring them back.
		writeError(w, http.StatusForbidden, "no one with this email is a member here; ask the owner to invite you")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	// One exchange per link. Tokens from a Friday Host without ids (before
	// 2026-12-16) still work, as before.
	if c.ID != "" {
		used, err := h.spendSsoToken(r.Context(), c)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "db error")
			return
		}
		if used {
			writeError(w, http.StatusUnauthorized, "this link was already used; open Friday again from Friday Host")
			return
		}
	}
	token, err := h.Issuer.IssueFor(r, userID, c.OrgID, role, email)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not issue token")
		return
	}
	if userID != c.Subject {
		log.Printf("sso: org %s, host account %s signed in as member %s", c.OrgID, c.Subject, userID)
	}
	writeJSON(w, http.StatusOK, authResponse{Token: token, OrgID: c.OrgID, Role: role, Email: email})
}

// spendSsoToken records the token's id; used reports it was already spent.
func (h *Handlers) spendSsoToken(ctx context.Context, c *Claims) (used bool, err error) {
	expires := time.Now().Add(time.Hour)
	if c.ExpiresAt != nil {
		expires = c.ExpiresAt.Time
	}
	_, _ = h.Pool.Exec(ctx, `DELETE FROM core.sso_used WHERE expires_at < now() - interval '1 day'`)
	tag, err := h.Pool.Exec(ctx,
		`INSERT INTO core.sso_used (jti, expires_at) VALUES ($1, $2) ON CONFLICT (jti) DO NOTHING`, c.ID, expires)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 0, nil
}
