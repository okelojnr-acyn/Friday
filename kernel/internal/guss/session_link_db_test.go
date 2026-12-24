package guss

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
	"github.com/acyn-innovation/friday/kernel/internal/db"
)

// Someone trying the demo links Telegram for their sign-in only: Guss works
// while it's live, and the link ends when they log out or it expires.
func TestSessionOnlyLink(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("KERNEL_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool, "../../migrations"); err != nil {
		t.Fatal(err)
	}
	var orgID, userID, sid string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug) VALUES ('Demo', 'demo-' || gen_random_uuid()) RETURNING id::text`).Scan(&orgID)
	pool.QueryRow(ctx, `INSERT INTO core.users (email) VALUES ('d-' || gen_random_uuid() || '@x.test') RETURNING id::text`).Scan(&userID)
	pool.Exec(ctx, `INSERT INTO core.memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`, orgID, userID)
	pool.QueryRow(ctx, `INSERT INTO core.sessions (user_id) VALUES ($1) RETURNING id::text`, userID).Scan(&sid)
	secret := strings.Repeat("ef", 20)
	pool.Exec(ctx, `INSERT INTO core.guss_service (org_id, token_hash) VALUES ($1, $2)`, orgID, sha(secret))
	key := serviceKeyPrefix + orgID + "_" + secret
	h := &Handlers{Pool: pool, Issuer: auth.NewIssuer("test-secret-test-secret-test-secret", time.Hour), SessionOnly: true}

	claims := func(s string) *auth.Claims {
		return &auth.Claims{OrgID: orgID, Role: "owner", Sid: s, RegisteredClaims: jwt.RegisteredClaims{Subject: userID}}
	}
	link := func(tg int64, c *auth.Claims) int {
		r := httptest.NewRequest(http.MethodPost, "/guss/svc/link-code", bytes.NewBufferString(`{"telegram_id": `+jsonInt(tg)+`, "name": "Tester"}`))
		r.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		h.LinkCode(w, r)
		code := strings.Split(strings.Split(w.Body.String(), `"code":"`)[1], `"`)[0]
		r = httptest.NewRequest(http.MethodPost, "/guss/link", bytes.NewBufferString(`{"code": "`+code+`"}`))
		r = r.WithContext(auth.WithClaims(r.Context(), c))
		w = httptest.NewRecorder()
		h.Link(w, r)
		return w.Code
	}
	token := func(tg int64) int {
		r := httptest.NewRequest(http.MethodPost, "/guss/svc/token", bytes.NewBufferString(`{"telegram_id": `+jsonInt(tg)+`}`))
		r.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		h.Token(w, r)
		return w.Code
	}

	// No session in the token: can't make a session-only link.
	if c := link(41, claims("")); c != http.StatusConflict {
		t.Fatalf("no sid: %d", c)
	}
	if c := link(42, claims(sid)); c != 200 {
		t.Fatalf("link: %d", c)
	}
	if c := token(42); c != 200 {
		t.Fatalf("Guss while signed in: %d", c)
	}
	// Logged out: Guss is refused and the link is gone.
	pool.Exec(ctx, `UPDATE core.sessions SET revoked_at = now() WHERE id::text = $1`, sid)
	if c := token(42); c != http.StatusNotFound {
		t.Fatalf("Guss after logout: %d", c)
	}
	var left int
	pool.QueryRow(ctx, `SELECT count(*) FROM core.guss_links WHERE org_id = $1 AND telegram_id = 42`, orgID).Scan(&left)
	if left != 0 {
		t.Fatal("link kept after logout")
	}

	// Expired (unused a day): ends the same way.
	var sid2 string
	pool.QueryRow(ctx, `INSERT INTO core.sessions (user_id) VALUES ($1) RETURNING id::text`, userID).Scan(&sid2)
	link(43, claims(sid2))
	pool.Exec(ctx, `UPDATE core.sessions SET last_seen_at = now() - interval '25 hours' WHERE id::text = $1`, sid2)
	if c := token(43); c != http.StatusNotFound {
		t.Fatalf("Guss after expiry: %d", c)
	}

	// A normal Friday keeps lasting links, whatever the sign-in does.
	h.SessionOnly = false
	if c := link(44, claims(sid2)); c != 200 || token(44) != 200 {
		t.Fatal("a lasting link stopped working")
	}
}
