package sampledata

import (
	"fmt"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/db"
)

func testPool(t *testing.T) *pgxpool.Pool {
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
	t.Cleanup(pool.Close)
	if err := db.Migrate(ctx, pool, "../../migrations"); err != nil {
		t.Fatal(err)
	}
	// A stand-in app: products, sales that need their product, a table
	// keyed on two columns, its outbox, and invoicing's invoices.
	for _, q := range []string{
		`CREATE SCHEMA IF NOT EXISTS sampletest`,
		`CREATE TABLE IF NOT EXISTS sampletest.products (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_id UUID NOT NULL, name TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS sampletest.sales (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_id UUID NOT NULL,
			product_id UUID NOT NULL REFERENCES sampletest.products(id))`,
		`CREATE TABLE IF NOT EXISTS sampletest.tags (org_id UUID NOT NULL, product_id UUID NOT NULL REFERENCES sampletest.products(id), tag TEXT NOT NULL,
			PRIMARY KEY (org_id, product_id, tag))`,
		`CREATE TABLE IF NOT EXISTS sampletest.event_outbox (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_id UUID NOT NULL, delivered_at TIMESTAMPTZ)`,
		`CREATE SCHEMA IF NOT EXISTS invoicing`,
		`CREATE TABLE IF NOT EXISTS invoicing.invoices (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_id UUID NOT NULL,
			etims_status TEXT NOT NULL DEFAULT 'unfiled')`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	return pool
}

func newOrg(t *testing.T, pool *pgxpool.Pool) string {
	var org string
	if err := pool.QueryRow(context.Background(), `INSERT INTO core.orgs (name, slug) VALUES ('Sample', 'sample-' || gen_random_uuid()) RETURNING id::text`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	return org
}

func count(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) int {
	var n int
	if err := pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// fakeSeed makes 3 products (one tagged), 2 sales, 1 invoice and an event
// that's delivered a moment later, like a real app's outbox.
func fakeSeed(pool *pgxpool.Pool, org string, failAfterProducts bool) Seeder {
	return func(ctx context.Context, _, _ string) error {
		var p1 string
		for i, name := range []string{"Sugar", "Milk", "Bread"} {
			var id string
			if err := pool.QueryRow(ctx, `INSERT INTO sampletest.products (org_id, name) VALUES ($1, $2) RETURNING id::text`, org, name).Scan(&id); err != nil {
				return err
			}
			if i == 0 {
				p1 = id
			}
		}
		if failAfterProducts {
			return errors.New("inventory fell over")
		}
		for _, q := range []string{
			`INSERT INTO sampletest.sales (org_id, product_id) VALUES ($1, $2)`,
			`INSERT INTO sampletest.sales (org_id, product_id) VALUES ($1, $2)`,
			`INSERT INTO sampletest.tags (org_id, product_id, tag) VALUES ($1, $2, 'staple')`,
		} {
			if _, err := pool.Exec(ctx, q, org, p1); err != nil {
				return err
			}
		}
		if _, err := pool.Exec(ctx, `INSERT INTO invoicing.invoices (org_id) VALUES ($1)`, org); err != nil {
			return err
		}
		var ev string
		if err := pool.QueryRow(ctx, `INSERT INTO sampletest.event_outbox (org_id) VALUES ($1) RETURNING id::text`, org).Scan(&ev); err != nil {
			return err
		}
		go func() {
			time.Sleep(700 * time.Millisecond)
			_, _ = pool.Exec(context.Background(), `UPDATE sampletest.event_outbox SET delivered_at = now() WHERE id = $1`, ev)
		}()
		return nil
	}
}

func do(h *Handler, method, org, role string) *httptest.ResponseRecorder {
	h.Claims = func(r *http.Request) (string, string, string, bool) { return org, role, "", true }
	w := httptest.NewRecorder()
	r := httptest.NewRequest(method, "/orgs/sample-data", nil)
	switch method {
	case "GET":
		h.Status(w, r)
	case "POST":
		h.Create(w, r)
	case "DELETE":
		h.Delete(w, r)
	}
	return w
}

func TestSeedThenRemoveLeavesOwnRecords(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	org := newOrg(t, pool)
	var own string // the owner's own product, from before the seed
	if err := pool.QueryRow(ctx, `INSERT INTO sampletest.products (org_id, name) VALUES ($1, 'My own') RETURNING id::text`, org).Scan(&own); err != nil {
		t.Fatal(err)
	}
	h := &Handler{Pool: pool, Seed: fakeSeed(pool, org, false), Settle: 10 * time.Second}

	if w := do(h, "POST", org, "admin"); w.Code != http.StatusForbidden {
		t.Fatalf("an admin seeded: %d", w.Code)
	}
	if w := do(h, "GET", org, "owner"); w.Code != 200 || !strings.Contains(w.Body.String(), `"offer":true`) {
		t.Fatalf("status before: %d %s", w.Code, w.Body)
	}
	if w := do(h, "POST", org, "owner"); w.Code != http.StatusCreated {
		t.Fatalf("seed: %d %s", w.Code, w.Body)
	}
	// 3 products + 2 sales + 1 tag + 1 invoice + 1 outbox event
	if n := count(t, pool, `SELECT count(*) FROM core.sample_rows WHERE org_id = $1`, org); n != 8 {
		t.Fatalf("%d sample rows recorded, want 8", n)
	}
	if n := count(t, pool, `SELECT count(*) FROM sampletest.event_outbox WHERE org_id = $1 AND delivered_at IS NULL`, org); n != 0 {
		t.Fatalf("seed returned before its events were delivered")
	}
	if n := count(t, pool, `SELECT count(*) FROM invoicing.invoices WHERE org_id = $1 AND etims_status = 'sample'`, org); n != 1 {
		t.Fatalf("sample invoice not kept away from eTIMS")
	}
	if w := do(h, "POST", org, "owner"); w.Code != http.StatusConflict {
		t.Fatalf("seeded twice: %d", w.Code)
	}
	if w := do(h, "GET", org, "owner"); !strings.Contains(w.Body.String(), `"state":"on"`) || !strings.Contains(w.Body.String(), `"offer":false`) {
		t.Fatalf("status while on: %s", w.Body)
	}

	// The owner sells a sample product for real: that product must stay.
	var milk string
	if err := pool.QueryRow(ctx, `SELECT id::text FROM sampletest.products WHERE org_id = $1 AND name = 'Milk'`, org).Scan(&milk); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO sampletest.sales (org_id, product_id) VALUES ($1, $2)`, org, milk); err != nil {
		t.Fatal(err)
	}

	w := do(h, "DELETE", org, "owner")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"deleted":7`) || !strings.Contains(w.Body.String(), `"kept":1`) {
		t.Fatalf("remove: %d %s", w.Code, w.Body)
	}
	if n := count(t, pool, `SELECT count(*) FROM sampletest.products WHERE org_id = $1`, org); n != 2 {
		t.Fatalf("%d products left, want 2 (own + the sold sample)", n)
	}
	if n := count(t, pool, `SELECT count(*) FROM sampletest.products WHERE org_id = $1 AND id = $2`, org, own); n != 1 {
		t.Fatal("the owner's own product was deleted")
	}
	if n := count(t, pool, `SELECT count(*) FROM sampletest.sales WHERE org_id = $1`, org); n != 1 {
		t.Fatalf("%d sales left, want the owner's 1", n)
	}
	for _, q := range []string{`SELECT count(*) FROM sampletest.tags WHERE org_id = $1`, `SELECT count(*) FROM invoicing.invoices WHERE org_id = $1`,
		`SELECT count(*) FROM core.sample_rows WHERE org_id = $1`, `SELECT count(*) FROM core.sample_data WHERE org_id = $1`} {
		if n := count(t, pool, q, org); n != 0 {
			t.Fatalf("%s: %d left", q, n)
		}
	}
	// Now it has a real sale, so no more samples.
	if _, err := pool.Exec(ctx, `INSERT INTO invoicing.invoices (org_id) VALUES ($1)`, org); err != nil {
		t.Fatal(err)
	}
	if w := do(h, "POST", org, "owner"); w.Code != http.StatusConflict {
		t.Fatalf("seeded a business with sales: %d", w.Code)
	}
	if n := count(t, pool, `SELECT count(*) FROM core.sample_data WHERE org_id = $1`, org); n != 0 {
		t.Fatal("a refused seed left its state behind")
	}
}

func TestFailedSeedLeavesNothing(t *testing.T) {
	pool := testPool(t)
	org := newOrg(t, pool)
	h := &Handler{Pool: pool, Seed: fakeSeed(pool, org, true), Settle: 5 * time.Second}
	if w := do(h, "POST", org, "owner"); w.Code != http.StatusBadGateway {
		t.Fatalf("failed seed: %d %s", w.Code, w.Body)
	}
	for _, q := range []string{`SELECT count(*) FROM sampletest.products WHERE org_id = $1`,
		`SELECT count(*) FROM core.sample_rows WHERE org_id = $1`, `SELECT count(*) FROM core.sample_data WHERE org_id = $1`} {
		if n := count(t, pool, q, org); n != 0 {
			t.Fatalf("%s: %d left after a failed seed", q, n)
		}
	}
}

func TestEtimsOnRefuses(t *testing.T) {
	pool := testPool(t)
	org := newOrg(t, pool)
	if _, err := pool.Exec(context.Background(), `INSERT INTO core.org_etims (org_id, enabled) VALUES ($1, true)`, org); err != nil {
		t.Fatal(err)
	}
	h := &Handler{Pool: pool, Seed: fakeSeed(pool, org, false), Settle: 5 * time.Second}
	if w := do(h, "POST", org, "owner"); w.Code != http.StatusConflict {
		t.Fatalf("seeded with eTIMS on: %d %s", w.Code, w.Body)
	}
	if n := count(t, pool, `SELECT count(*) FROM sampletest.products WHERE org_id = $1`, org); n != 0 {
		t.Fatal("the seed ran")
	}
}

// A pooled connection that ran set_config('app.current_org_id', x, true)
// before holds '' there; an app's RLS policy then casts '' to uuid and the
// read fails. Status and seed must read as the business (2026-12-23: the
// shared box offered no samples and every seed failed with 22P02).
func TestReadsAsTheOrgUnderRLS(t *testing.T) {
	base := testPool(t)
	ctx := context.Background()
	for _, q := range []string{
		`CREATE SCHEMA IF NOT EXISTS samplerls`,
		`CREATE TABLE IF NOT EXISTS samplerls.items (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_id UUID NOT NULL)`,
		`ALTER TABLE samplerls.items ENABLE ROW LEVEL SECURITY`,
		`ALTER TABLE samplerls.items FORCE ROW LEVEL SECURITY`,
		`DROP POLICY IF EXISTS org_isolation ON samplerls.items`,
		`CREATE POLICY org_isolation ON samplerls.items
			USING (org_id = current_setting('app.current_org_id', true)::uuid)
			WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid)`,
	} {
		if _, err := base.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	cfg, err := pgxpool.ParseConfig(os.Getenv("KERNEL_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	cfg.AfterConnect = func(ctx context.Context, c *pgx.Conn) error {
		_, err := c.Exec(ctx, `SET app.current_org_id = ''`) // what a reused connection holds
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	org := newOrg(t, pool)
	seed := func(ctx context.Context, _, _ string) error {
		return asOrg(ctx, pool, org, func(q querier) error {
			_, err := q.Exec(ctx, `INSERT INTO samplerls.items (org_id) VALUES ($1)`, org)
			return err
		})
	}
	h := &Handler{Pool: pool, Seed: seed, Settle: 5 * time.Second}
	if w := do(h, "GET", org, "owner"); w.Code != 200 || !strings.Contains(w.Body.String(), `"offer":true`) {
		t.Fatalf("status: %d %s", w.Code, w.Body)
	}
	if w := do(h, "POST", org, "owner"); w.Code != http.StatusCreated {
		t.Fatalf("seed: %d %s", w.Code, w.Body)
	}
	if n := count(t, pool, `SELECT count(*) FROM core.sample_rows WHERE org_id = $1 AND table_name = '"samplerls"."items"'`, org); n != 1 {
		t.Fatalf("%d RLS rows recorded, want 1", n)
	}
	if w := do(h, "DELETE", org, "owner"); w.Code != 200 || !strings.Contains(w.Body.String(), `"deleted":1`) {
		t.Fatalf("remove: %d %s", w.Code, w.Body)
	}
}

// The restaurant sample's dishes take real ingredients: every recipe line
// names a product the seed made, so portions left and restock work in a trial.
func TestRestaurantSampleHasRecipes(t *testing.T) {
	made := map[string]bool{}
	n := 0
	api := func(method, path string, body, out any) error {
		b := body.(map[string]any)
		switch path {
		case "/api/inventory/products":
			n++
			id := fmt.Sprintf("p%d", n)
			made[id] = true
			out.(*struct {
				ID string `json:"id"`
			}).ID = id
		case "/api/hospitality/menu":
			lines, _ := b["recipe"].([]map[string]any)
			if len(lines) == 0 {
				t.Errorf("%v has no recipe", b["name"])
			}
			for _, l := range lines {
				if !made[l["product_id"].(string)] || l["unit_cost_cents"].(int64) <= 0 {
					t.Errorf("%v: bad recipe line %v", b["name"], l)
				}
			}
		}
		return nil
	}
	if err := seedRestaurant(api); err != nil {
		t.Fatal(err)
	}
	if n < 10 {
		t.Fatalf("only %d ingredients", n)
	}
}

// Samples aren't real data; the owner's first invoice is (Friday Host locks
// the business type on it).
func TestRealDataIgnoresSamples(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	org := newOrg(t, pool)
	h := &Handler{Pool: pool, Seed: fakeSeed(pool, org, false), Settle: 10 * time.Second}
	real := func() string {
		h.Claims = func(r *http.Request) (string, string, string, bool) { return org, "owner", "", true }
		w := httptest.NewRecorder()
		h.RealData(w, httptest.NewRequest("GET", "/orgs/real-data", nil))
		if w.Code != 200 {
			t.Fatalf("real data: %d %s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	if b := real(); !strings.Contains(b, `"real":false`) {
		t.Fatalf("new business: %s", b)
	}
	if w := do(h, "POST", org, "owner"); w.Code != http.StatusCreated {
		t.Fatalf("seed: %d %s", w.Code, w.Body)
	}
	if b := real(); !strings.Contains(b, `"real":false`) {
		t.Fatalf("samples counted as real: %s", b)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO invoicing.invoices (org_id) VALUES ($1)`, org); err != nil {
		t.Fatal(err)
	}
	if b := real(); !strings.Contains(b, `"real":true`) || !strings.Contains(b, `invoicing`) {
		t.Fatalf("own invoice: %s", b)
	}
}
