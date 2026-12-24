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

// A cashier added with just a name and a PIN has no email to sign in with:
// the owner makes their Telegram link, and only for such a cashier.
func TestOwnerLinksATillOnlyCashier(t *testing.T) {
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
	var orgID, owner, cashier, staff, other string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug) VALUES ('Duka', 'duka-' || gen_random_uuid()) RETURNING id::text`).Scan(&orgID)
	user := func(email, role string) string {
		var id string
		pool.QueryRow(ctx, `INSERT INTO core.users (email, full_name) VALUES ($1, 'X') RETURNING id::text`, email).Scan(&id)
		pool.Exec(ctx, `INSERT INTO core.memberships (org_id, user_id, role) VALUES ($1, $2, $3)`, orgID, id, role)
		return id
	}
	tag := strings.ReplaceAll(time.Now().Format("150405.000000"), ".", "")
	owner = user("o-"+tag+"@x.test", "owner")
	cashier = user("pos-"+tag+"@"+auth.TillOnlyDomain, "member")
	staff = user("s-"+tag+"@x.test", "member")
	pool.QueryRow(ctx, `INSERT INTO core.users (email) VALUES ('pos-z`+tag+`@`+auth.TillOnlyDomain+`') RETURNING id::text`).Scan(&other) // not in this business
	secret := strings.Repeat("cd", 20)
	pool.Exec(ctx, `INSERT INTO core.guss_service (org_id, token_hash, bot_username) VALUES ($1, $2, 'duka_bot')`, orgID, sha(secret))
	key := serviceKeyPrefix + orgID + "_" + secret
	h := &Handlers{Pool: pool, Issuer: auth.NewIssuer("test-secret-test-secret-test-secret", time.Hour)}

	ask := func(c *auth.Claims, target string) (int, string) {
		r := httptest.NewRequest(http.MethodPost, "/guss/link-code/"+target, nil)
		r.SetPathValue("user_id", target)
		r = r.WithContext(auth.WithClaims(r.Context(), c))
		w := httptest.NewRecorder()
		h.CashierLinkCode(w, r)
		return w.Code, w.Body.String()
	}
	as := func(id, role, via string) *auth.Claims {
		return &auth.Claims{OrgID: orgID, Role: role, Via: via, RegisteredClaims: jwt.RegisteredClaims{Subject: id}}
	}

	if c, _ := ask(as(staff, "member", ""), cashier); c != http.StatusForbidden {
		t.Fatalf("a member made a cashier's link: %d", c)
	}
	if c, _ := ask(as(owner, "owner", "pos"), cashier); c != http.StatusForbidden {
		t.Fatalf("a till PIN session made a link: %d", c)
	}
	if c, _ := ask(as(owner, "owner", ""), staff); c != http.StatusConflict {
		t.Fatalf("linked someone who has an email: %d", c)
	}
	if c, _ := ask(as(owner, "owner", ""), other); c != http.StatusNotFound {
		t.Fatalf("linked someone from another business: %d", c)
	}
	c, body := ask(as(owner, "owner", ""), cashier)
	if c != 200 || !strings.Contains(body, "https://t.me/duka_bot?start=link-") {
		t.Fatalf("cashier link: %d %s", c, body)
	}
	code := strings.Split(strings.Split(body, "start=link-")[1], `"`)[0]

	// The cashier opens it: their Telegram is theirs, once.
	redeem := func() int {
		r := httptest.NewRequest(http.MethodPost, "/guss/svc/redeem", bytes.NewBufferString(`{"code": "`+code+`", "telegram_id": 777, "name": "Juma"}`))
		r.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		h.Redeem(w, r)
		return w.Code
	}
	if c := redeem(); c != 200 {
		t.Fatalf("redeem: %d", c)
	}
	var linked string
	pool.QueryRow(ctx, `SELECT user_id::text FROM core.guss_links WHERE org_id = $1 AND telegram_id = 777`, orgID).Scan(&linked)
	if linked != cashier {
		t.Fatalf("linked to %q, want the cashier", linked)
	}
	if c := redeem(); c != http.StatusNotFound {
		t.Fatalf("a used link worked again: %d", c)
	}
}
