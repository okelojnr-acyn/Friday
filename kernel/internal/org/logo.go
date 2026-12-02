package org

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
)

// Logo is the business's logo, uploaded on Store settings and stored here
// like a product photo: PUT and DELETE /orgs/storefront/logo (owner or
// admin), GET /public/logos/{org} (anyone; a logo is public by nature).
// An uploaded logo wins over the older logo_url link field.
type Logo struct {
	Pool *pgxpool.Pool
	// PublicURL is the kernel's address as websites reach it.
	PublicURL string
}

const maxLogoBytes = 2 << 20

var logoTypes = []string{"image/png", "image/jpeg", "image/webp"}

// checkLogo says what's wrong with an upload, in words for an owner. The
// bytes must really be the type claimed: the file is served publicly.
func checkLogo(contentType string, data []byte) string {
	ct := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	switch {
	case len(data) == 0:
		return "the logo file is empty"
	case len(data) > maxLogoBytes:
		return "the logo is over 2 MB"
	case !slices.Contains(logoTypes, ct), http.DetectContentType(data) != ct:
		return "the logo is a PNG, JPEG or WebP image"
	}
	return ""
}

// LogoURL is where websites fetch an org's uploaded logo; v changes with it.
func LogoURL(publicURL, orgID, sha string) string {
	return logoBase(publicURL) + orgID + "?v=" + sha
}

func logoBase(publicURL string) string {
	return strings.TrimRight(publicURL, "/") + "/public/logos/"
}

// WithLogo puts the uploaded logo's URL into s, when there is one.
func WithLogo(ctx context.Context, pool *pgxpool.Pool, publicURL, orgID string, s *Storefront) {
	var sha string
	if pool.QueryRow(ctx, `SELECT sha FROM core.org_logos WHERE org_id::text = $1`, orgID).Scan(&sha) == nil {
		s.LogoURL = LogoURL(publicURL, orgID, sha)
	}
}

func (l *Logo) owner(w http.ResponseWriter, r *http.Request) (string, bool) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		writeSettingsJSON(w, http.StatusUnauthorized, map[string]string{"error": "missing or invalid token"})
		return "", false
	}
	if claims.Via != "" || (claims.Role != "owner" && claims.Role != "admin") {
		writeSettingsJSON(w, http.StatusForbidden, map[string]string{"error": "only owners and admins change the logo"})
		return "", false
	}
	return claims.OrgID, true
}

// Put stores the request body as the logo and answers {"logo_url"}.
func (l *Logo) Put(w http.ResponseWriter, r *http.Request) {
	orgID, ok := l.owner(w, r)
	if !ok {
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxLogoBytes))
	if err != nil {
		writeSettingsJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "the logo is over 2 MB"})
		return
	}
	if msg := checkLogo(r.Header.Get("Content-Type"), data); msg != "" {
		writeSettingsJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": msg})
		return
	}
	sum := sha256.Sum256(data)
	sha := hex.EncodeToString(sum[:8])
	ct := http.DetectContentType(data)
	// The old link field goes, so removing the upload later leaves no logo.
	if _, err := l.Pool.Exec(r.Context(), `
		WITH up AS (
			INSERT INTO core.org_logos (org_id, content_type, data, sha, updated_at) VALUES ($1::uuid, $2, $3, $4, now())
			ON CONFLICT (org_id) DO UPDATE SET content_type = $2, data = $3, sha = $4, updated_at = now()
		)
		UPDATE core.orgs SET storefront = storefront - 'logo_url' WHERE id = $1::uuid`, orgID, ct, data, sha); err != nil {
		writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not save the logo"})
		return
	}
	writeSettingsJSON(w, http.StatusOK, map[string]string{"logo_url": LogoURL(l.PublicURL, orgID, sha)})
}

// Delete removes the uploaded logo.
func (l *Logo) Delete(w http.ResponseWriter, r *http.Request) {
	orgID, ok := l.owner(w, r)
	if !ok {
		return
	}
	if _, err := l.Pool.Exec(r.Context(), `DELETE FROM core.org_logos WHERE org_id = $1::uuid`, orgID); err != nil {
		writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not remove the logo"})
		return
	}
	writeSettingsJSON(w, http.StatusOK, map[string]string{"logo_url": ""})
}

// Get serves the logo to any site; ?v=<sha> makes it cacheable for good.
func (l *Logo) Get(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("org")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")
	if len(orgID) != 36 {
		http.NotFound(w, r)
		return
	}
	var ct, sha string
	var data []byte
	err := l.Pool.QueryRow(r.Context(), `SELECT content_type, data, sha FROM core.org_logos WHERE org_id::text = $1`, orgID).Scan(&ct, &data, &sha)
	if errors.Is(err, pgx.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "try again shortly", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'")
	if r.URL.Query().Get("v") == sha {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=300")
	}
	w.Write(data)
}
