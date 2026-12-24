package guss

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/db"
)

// An app turned on that the owner never decided about: Guss may read it.
// A "none" stays none, a "write" stays write; no Guss, nothing happens.
func TestReadNewAppsKeepsTheOwnersChoices(t *testing.T) {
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
	var orgID, other string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug) VALUES ('Cafe', 'cafe-' || gen_random_uuid()) RETURNING id::text`).Scan(&orgID)
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug) VALUES ('NoGuss', 'ng-' || gen_random_uuid()) RETURNING id::text`).Scan(&other)
	pool.Exec(ctx, `INSERT INTO core.guss_service (org_id, access) VALUES ($1, '{"inventory": "write", "properties": "none"}')`, orgID)
	h := &Handlers{Pool: pool}

	h.ReadNewApps(orgID, []string{"hospitality", "properties", "inventory"})
	var raw []byte
	pool.QueryRow(ctx, `SELECT access FROM core.guss_service WHERE org_id = $1`, orgID).Scan(&raw)
	var got map[string]string
	json.Unmarshal(raw, &got)
	want := map[string]string{"hospitality": "read", "properties": "none", "inventory": "write"}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("access %v, want %v", got, want)
		}
	}
	h.ReadNewApps(other, []string{"hospitality"}) // no Guss here: no row made
	var n int
	pool.QueryRow(ctx, `SELECT count(*) FROM core.guss_service WHERE org_id = $1`, other).Scan(&n)
	if n != 0 {
		t.Fatal("a business without Guss got one")
	}
}
