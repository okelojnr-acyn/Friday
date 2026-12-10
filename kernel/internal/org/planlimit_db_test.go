package org

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
	"github.com/acyn-innovation/friday/kernel/internal/db"
)

// A Friday Cloud business (max_stores 1) cannot add a second store; other
// kinds, renaming its store and a business with no caps are untouched.
func TestPlanLimitStores(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set on CI")
		}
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
	newOrg := func(caps int) (string, string) {
		var org, main string
		if err := pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, max_stores, max_staff) VALUES ('Cap', 'cap-' || gen_random_uuid(), $1, $1 * 10) RETURNING id::text`, caps).Scan(&org); err != nil {
			t.Fatal(err)
		}
		pool.QueryRow(ctx, `SELECT id::text FROM core.locations WHERE org_id::text = $1 AND name = 'Main'`, org).Scan(&main)
		return org, main
	}
	p := &People{Pool: pool}
	do := func(org, method, path, body string) (int, map[string]any) {
		r := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		r = r.WithContext(auth.WithClaims(r.Context(), &auth.Claims{OrgID: org, Role: "owner", RegisteredClaims: jwt.RegisteredClaims{Subject: "u"}}))
		w := httptest.NewRecorder()
		mux := http.NewServeMux()
		mux.HandleFunc("POST /orgs/locations", p.SaveLocation)
		mux.HandleFunc("PATCH /orgs/locations/{id}", p.SaveLocation)
		mux.HandleFunc("GET /orgs/limits", p.Limits)
		mux.ServeHTTP(w, r)
		var v map[string]any
		json.Unmarshal(w.Body.Bytes(), &v)
		return w.Code, v
	}

	org, main := newOrg(1)
	code, v := do(org, "POST", "/orgs/locations", `{"name":"Westlands","kind":"store"}`)
	if code != http.StatusForbidden || v["code"] != "plan_limit" || v["error"] != auth.PlanLimitMessage {
		t.Fatalf("second store: %d %v", code, v)
	}
	if code, _ := do(org, "POST", "/orgs/locations", `{"name":"Depot","kind":"warehouse"}`); code != 200 {
		t.Fatalf("a warehouse: %d", code)
	}
	if code, _ := do(org, "PATCH", "/orgs/locations/"+main, `{"name":"Duka","kind":"store"}`); code != 200 {
		t.Fatalf("renaming the one store: %d", code)
	}
	_, depot := do(org, "POST", "/orgs/locations", `{"name":"Depot 2","kind":"warehouse"}`)
	if code, _ := do(org, "PATCH", "/orgs/locations/"+depot["id"].(string), `{"name":"Depot 2","kind":"store"}`); code != http.StatusForbidden {
		t.Fatalf("turning a warehouse into a second store: %d", code)
	}
	code, v = do(org, "GET", "/orgs/limits", "")
	if code != 200 || v["max_stores"] != float64(1) || v["max_staff"] != float64(10) || v["stores"] != float64(1) {
		t.Fatalf("limits: %d %v", code, v)
	}

	free, _ := newOrg(0)
	for _, n := range []string{"A", "B", "C"} {
		if code, _ := do(free, "POST", "/orgs/locations", `{"name":"`+n+`","kind":"store"}`); code != 200 {
			t.Fatalf("uncapped store %s: %d", n, code)
		}
	}
}
