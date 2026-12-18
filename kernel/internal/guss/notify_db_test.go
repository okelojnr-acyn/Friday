package guss

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/db"
	"github.com/acyn-innovation/friday/kernel/internal/inbox"
	"github.com/acyn-innovation/friday/kernel/internal/sealed"
)

// A website food order reaches, through the business's own Guss, the linked
// people allowed to work Hospitality's orders, and only while the business
// lets Guss read Hospitality (Integrations, Guss). A person in two
// businesses is told which one.
func TestFoodOrderNoticeThroughGuss(t *testing.T) {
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
	var mu sync.Mutex
	var sent []map[string]any
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		json.NewDecoder(r.Body).Decode(&b)
		mu.Lock()
		sent = append(sent, b)
		mu.Unlock()
		w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	box, _ := sealed.New(base64.StdEncoding.EncodeToString([]byte(strings.Repeat("k", 32))))
	h := &Handlers{Pool: pool, Box: box, Client: srv.Client(), WebURL: "https://friday.test"}

	newOrg := func(name string) string {
		var id string
		if err := pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug) VALUES ($1, $1 || '-' || gen_random_uuid()) RETURNING id::text`, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		cfg, _ := json.Marshal(config{URL: srv.URL, Token: "t"})
		sealedCfg, _ := box.Seal(cfg)
		if _, err := pool.Exec(ctx, `INSERT INTO core.integration_credentials (org_id, provider, config) VALUES ($1, 'guss', $2)`, id, sealedCfg); err != nil {
			t.Fatal(err)
		}
		return id
	}
	mama, other := newOrg("Mama Kitchen"), newOrg("Mama Shop")
	member := func(org, user, role string, perms ...string) {
		if _, err := pool.Exec(ctx, `INSERT INTO core.memberships (org_id, user_id, role, perms) VALUES ($1, $2, $3, coalesce($4, '{}'::text[]))`, org, user, role, perms); err != nil {
			t.Fatal(err)
		}
	}
	linked := func(org, user string, telegram int64) {
		if _, err := pool.Exec(ctx, `INSERT INTO core.guss_links (org_id, telegram_id, user_id) VALUES ($1, $2, $3)`, org, telegram, user); err != nil {
			t.Fatal(err)
		}
	}
	person := func() string {
		var id string
		pool.QueryRow(ctx, `INSERT INTO core.users (email) VALUES (gen_random_uuid() || '@x.test') RETURNING id::text`).Scan(&id)
		return id
	}
	owner, waiter, storeman := person(), person(), person()
	member(mama, owner, "owner")
	member(mama, waiter, "member", "service")
	member(mama, storeman, "member", "warehouse")
	member(other, owner, "owner") // the owner has a second business
	linked(mama, owner, 101)
	linked(mama, waiter, 102)
	linked(mama, storeman, 103)
	linked(other, owner, 101)

	payload, _ := json.Marshal(inbox.Notice{ToCan: "hospitality.write", FromName: "Akinyi", Note: "0712345678", Description: "2 × Chapati",
		AmountCents: 14000, Currency: "KES", Method: "pickup", Status: "collection"})
	access := func(org, level string) {
		if _, err := pool.Exec(ctx, `INSERT INTO core.guss_service (org_id, access) VALUES ($1, jsonb_build_object('hospitality', $2::text))
			ON CONFLICT (org_id) DO UPDATE SET access = EXCLUDED.access`, org, level); err != nil {
			t.Fatal(err)
		}
	}

	// Guss kept out of Hospitality: nobody hears of the order through Guss.
	access(mama, "none")
	if err := h.Notify(ctx, mama, "hospitality.food_order.placed", payload); err != nil {
		t.Fatal(err)
	}
	if len(sent) != 0 {
		t.Fatalf("Guss without Hospitality access relayed the order: %v", sent)
	}

	access(mama, "read")
	if err := h.Notify(ctx, mama, "hospitality.food_order.placed", payload); err != nil {
		t.Fatal(err)
	}
	got := map[int64]string{}
	for _, b := range sent {
		got[int64(b["telegram_id"].(float64))] = b["text"].(string)
	}
	ids := make([]int64, 0, len(got))
	for id := range got {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	if !slices.Equal(ids, []int64{101, 102}) {
		t.Fatalf("told %v, want the owner and the waiter, not the storeman", ids)
	}
	if !strings.HasPrefix(got[101], "Mama Kitchen · New online order: Akinyi 0712345678") || !strings.Contains(got[101], "/hospitality?org="+mama) {
		t.Fatalf("owner (in two businesses) got %q", got[101])
	}
	if !strings.HasPrefix(got[102], "New online order: ") || !strings.HasSuffix(got[102], "/pos.html") {
		t.Fatalf("waiter got %q", got[102])
	}
}
