package org

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
	"github.com/acyn-innovation/friday/kernel/internal/db"
	"github.com/acyn-innovation/friday/kernel/internal/registry"
)

// A vet shop (pharmacy) reaches its own apps and what they use, never
// Properties, Fleets, Hospitality or Web3.
func TestReachableFollowsWhatAppsUse(t *testing.T) {
	r := Reachable(TradeApps["pharmacy"])
	for _, app := range []string{"crm", "invoicing", "inventory", "accounting", "minions", "projects"} {
		if !r[app] {
			t.Errorf("pharmacy can't reach %s", app)
		}
	}
	for _, app := range []string{"properties", "fleets", "hospitality", "web3"} {
		if r[app] {
			t.Errorf("pharmacy reaches %s", app)
		}
	}
	// Services has no Inventory, but its till still lists products.
	if !Reachable(TradeApps["services"])["inventory"] {
		t.Error("the till's products are off for services")
	}
	// Everything off: the base still works.
	if r := Reachable(nil); !r["invoicing"] || !r["minions"] || r["crm"] {
		t.Errorf("nothing on: %v", r)
	}
	if got := fmt.Sprint(NeededBy("inventory", []string{"fleets", "invoicing", "crm"})); got != "[fleets invoicing]" {
		t.Errorf("needed by: %s", got)
	}
}

// Every trade names real apps, every offered trade has its apps, and an
// unknown one falls back to "other".
func TestTradesAreComplete(t *testing.T) {
	known := map[string]bool{}
	for _, a := range registry.Load() {
		known[a.Name] = true
	}
	for trade, apps := range TradeApps {
		for _, a := range apps {
			if !known[a] {
				t.Errorf("%s names unknown app %s", trade, a)
			}
		}
	}
	for app, needs := range Needs {
		for _, a := range append(needs, app) {
			if !known[a] {
				t.Errorf("Needs names unknown app %s", a)
			}
		}
	}
	for _, tr := range Trades {
		if _, ok := TradeApps[tr.Key]; !ok {
			t.Errorf("offered trade %s has no apps", tr.Key)
		}
	}
	if KnownTrade("casino") != "other" || KnownTrade("hotel") != "hotel" {
		t.Error("KnownTrade")
	}
}

// The Apps page: which apps the trade usually uses, which on apps use an
// app, and setting the trade (owners and admins; it turns nothing off).
func TestCatalogSuggestsByTrade(t *testing.T) {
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
	c := &Catalog{Pool: pool, Apps: registry.Load(), On: &AppsOn{Pool: pool}}
	if err := c.SeedApps(ctx); err != nil {
		t.Fatal(err)
	}
	var org string
	if err := pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug) VALUES ('Vet', 'vet-' || gen_random_uuid()) RETURNING id::text`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	// An older business: every app on.
	if _, err := pool.Exec(ctx, `INSERT INTO core.app_installs (org_id, app_name) SELECT $1::uuid, name FROM core.apps`, org); err != nil {
		t.Fatal(err)
	}
	do := func(role, method, path, body string) (int, []byte) {
		r := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		r = r.WithContext(auth.WithClaims(r.Context(), &auth.Claims{OrgID: org, Role: role, RegisteredClaims: jwt.RegisteredClaims{Subject: "u"}}))
		w := httptest.NewRecorder()
		mux := http.NewServeMux()
		mux.HandleFunc("GET /orgs/apps", c.List)
		mux.HandleFunc("GET /orgs/trade", c.Trade)
		mux.HandleFunc("PUT /orgs/trade", c.SetTrade)
		mux.Handle("DELETE /orgs/apps/{app}/install", c.SetInstalled(false))
		mux.ServeHTTP(w, r)
		return w.Code, w.Body.Bytes()
	}
	type app struct {
		Name      string   `json:"name"`
		Installed bool     `json:"installed"`
		Usual     *bool    `json:"usual"`
		NeededBy  []string `json:"needed_by"`
	}
	list := func() map[string]app {
		code, body := do("owner", "GET", "/orgs/apps", "")
		if code != 200 {
			t.Fatalf("list: %d %s", code, body)
		}
		var apps []app
		json.Unmarshal(body, &apps)
		out := map[string]app{}
		for _, a := range apps {
			out[a.Name] = a
		}
		return out
	}
	if a := list()["properties"]; a.Usual != nil {
		t.Fatalf("no trade yet, but properties says usual=%v", *a.Usual)
	}
	if code, _ := do("member", "PUT", "/orgs/trade", `{"trade":"pharmacy"}`); code != http.StatusForbidden {
		t.Fatalf("a member set the trade: %d", code)
	}
	if code, _ := do("owner", "PUT", "/orgs/trade", `{"trade":"casino"}`); code != http.StatusBadRequest {
		t.Fatalf("unknown trade: %d", code)
	}
	if code, body := do("owner", "PUT", "/orgs/trade", `{"trade":"pharmacy"}`); code != http.StatusNoContent {
		t.Fatalf("set trade: %d %s", code, body)
	}
	apps := list()
	if p := apps["properties"]; p.Usual == nil || *p.Usual || !p.Installed {
		t.Fatalf("properties: %+v (setting the trade must turn nothing off)", p)
	}
	if i := apps["inventory"]; i.Usual == nil || !*i.Usual || fmt.Sprint(i.NeededBy) == "[]" {
		t.Fatalf("inventory: %+v", i)
	}
	if _, body := do("owner", "GET", "/orgs/trade", ""); !bytes.Contains(body, []byte(`"trade":"pharmacy"`)) {
		t.Fatalf("trade: %s", body)
	}
	// Turning Properties off: it stops being reachable at once.
	if !c.On.Reaches(ctx, org, "properties") {
		t.Fatal("properties unreachable while on")
	}
	if code, _ := do("owner", "DELETE", "/orgs/apps/properties/install", ""); code != http.StatusNoContent {
		t.Fatalf("turn off: %d", code)
	}
	if c.On.Reaches(ctx, org, "properties") {
		t.Fatal("properties still reachable after turning it off")
	}
	if code, _ := do("owner", "DELETE", "/orgs/apps/nope/install", ""); code != http.StatusNotFound {
		t.Fatalf("unknown app: %d", code)
	}

	// The supermarket becomes a restaurant: Hospitality comes on (and only
	// what was off is named); nothing it had is turned off.
	pool.Exec(ctx, `DELETE FROM core.app_installs WHERE org_id = $1::uuid AND app_name = 'hospitality'`, org)
	code, body := do("owner", "PUT", "/orgs/trade", `{"trade":"restaurant","turn_on":true}`)
	if code != 200 || !bytes.Contains(body, []byte(`"turned_on":["hospitality"]`)) {
		t.Fatalf("restaurant: %d %s", code, body)
	}
	apps = list()
	if !apps["hospitality"].Installed || !c.On.Reaches(ctx, org, "hospitality") {
		t.Fatal("hospitality not on for a restaurant")
	}
	if apps["fleets"].Installed != true {
		t.Fatal("turning a trade's apps on turned another one off")
	}
	if _, body := do("owner", "PUT", "/orgs/trade", `{"trade":"restaurant","turn_on":true}`); !bytes.Contains(body, []byte(`"turned_on":[]`)) {
		t.Fatalf("again: %s", body)
	}

	// Friday Host takes the type over (system/dev/PLAN-BUSINESS-TYPE.md): an
	// exact switch while trying things out turns the old type's apps off;
	// from then on Friday's own settings can't change it.
	code, body = do("owner", "PUT", "/orgs/trade", `{"trade":"rentals","turn_on":true,"managed":true,"exact":true}`)
	if code != 200 || !bytes.Contains(body, []byte(`"properties"`)) || !bytes.Contains(body, []byte(`"turned_off":[`)) || !bytes.Contains(body, []byte(`"hospitality"`)) {
		t.Fatalf("managed exact switch: %d %s", code, body)
	}
	if apps = list(); apps["hospitality"].Installed || apps["inventory"].Installed || !apps["properties"].Installed {
		t.Fatalf("after an exact switch to rentals: %+v", apps)
	}
	if code, _ := do("owner", "PUT", "/orgs/trade", `{"trade":"shop"}`); code != http.StatusConflict {
		t.Fatalf("Friday changed a managed type: %d", code)
	}
	if _, body := do("owner", "GET", "/orgs/trade", ""); !bytes.Contains(body, []byte(`"managed":true`)) || !bytes.Contains(body, []byte(`"trade":"rentals"`)) {
		t.Fatalf("managed trade: %s", body)
	}
}
