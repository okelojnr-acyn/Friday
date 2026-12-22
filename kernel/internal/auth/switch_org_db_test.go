package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/acyn-innovation/friday/kernel/internal/db"
)

// A person in two businesses sees both and can switch; a business they are
// not in is refused, and a till (Via) token can't switch at all.
func TestSwitchOrg(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set on CI")
		}
		t.Skip("KERNEL_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool, "../../migrations"); err != nil {
		t.Fatal(err)
	}
	var a, b, other, user string
	for _, p := range []*string{&a, &b, &other} {
		if err := pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug) VALUES ('Shop', 'shop-' || gen_random_uuid()) RETURNING id::text`).Scan(p); err != nil {
			t.Fatal(err)
		}
	}
	if err := pool.QueryRow(ctx, `INSERT INTO core.users (email) VALUES (gen_random_uuid() || '@x.test') RETURNING id::text`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	for org, role := range map[string]string{a: "owner", b: "member"} {
		if _, err := pool.Exec(ctx, `INSERT INTO core.memberships (org_id, user_id, role) VALUES ($1, $2, $3)`, org, user, role); err != nil {
			t.Fatal(err)
		}
	}
	iss := NewIssuer("test-secret", time.Hour)
	h := &Handlers{Pool: pool, Issuer: iss}
	tok, _ := iss.Issue(user, a, "owner", "o@x.test")
	via, _ := iss.IssueVia(user, a, "owner", "o@x.test", "pos", nil, time.Minute)

	call := func(token string, fn http.HandlerFunc, body string) (int, []byte) {
		r := httptest.NewRequest("POST", "/", strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		RequireAuth(iss)(fn).ServeHTTP(rec, r)
		return rec.Code, rec.Body.Bytes()
	}
	code, raw := call(tok, h.MyOrgs, "")
	var orgs []myOrg
	json.Unmarshal(raw, &orgs)
	if code != 200 || len(orgs) != 2 || !orgs[0].Current && !orgs[1].Current {
		t.Fatalf("orgs: %d %s", code, raw)
	}
	code, raw = call(tok, h.SwitchOrg, `{"org_id":"`+b+`"}`)
	var out authResponse
	json.Unmarshal(raw, &out)
	if code != 200 || out.OrgID != b || out.Role != "member" {
		t.Fatalf("switch: %d %s", code, raw)
	}
	if c, err := iss.Verify(out.Token); err != nil || c.OrgID != b || c.Role != "member" {
		t.Fatalf("new token not for org b: %v", err)
	}
	if code, _ = call(tok, h.SwitchOrg, `{"org_id":"`+other+`"}`); code != http.StatusForbidden {
		t.Fatalf("switched into a business they are not in: %d", code)
	}
	if code, _ = call(via, h.SwitchOrg, `{"org_id":"`+b+`"}`); (code != http.StatusUnauthorized && code != http.StatusForbidden) {
		t.Fatalf("till token switched: %d", code)
	}

	// The till session (its own device session in production, via IssueFor): owner yes, a
	// member no, a till token no.
	code, raw = call(tok, h.TillSession, "")
	out = authResponse{}
	json.Unmarshal(raw, &out)
	if code != http.StatusCreated || out.OrgID != a || out.Role != "owner" {
		t.Fatalf("till session: %d %s", code, raw)
	}
	member, _ := iss.Issue(user, b, "member", "o@x.test")
	if code, _ = call(member, h.TillSession, ""); code != http.StatusForbidden {
		t.Fatalf("member got a till session: %d", code)
	}
	// A stale token that still says owner after a demotion is refused too.
	stale, _ := iss.Issue(user, b, "owner", "o@x.test")
	if code, _ = call(stale, h.TillSession, ""); code != http.StatusForbidden {
		t.Fatalf("stale owner token got a till session: %d", code)
	}
	if code, _ = call(via, h.TillSession, ""); code != http.StatusUnauthorized && code != http.StatusForbidden {
		t.Fatalf("till token got a till session: %d", code)
	}
}
