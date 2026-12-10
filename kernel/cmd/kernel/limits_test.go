package main

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/db"
	"github.com/acyn-innovation/friday/kernel/internal/org"
	"github.com/acyn-innovation/friday/kernel/internal/registry"
)

// `kernel limits` stores the caps; 0 clears them; a new business has none.
func TestLimitsCommand(t *testing.T) {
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
	if err := (&org.Catalog{Pool: pool, Apps: registry.Load()}).SeedApps(ctx); err != nil {
		t.Fatal(err)
	}
	orgID, _, err := bootstrap(ctx, pool, "Cap Shop", fmt.Sprintf("c%d@x.test", time.Now().UnixNano()), "")
	if err != nil {
		t.Fatal(err)
	}
	caps := func() (stores, staff int) {
		pool.QueryRow(ctx, `SELECT max_stores, max_staff FROM core.orgs WHERE id::text = $1`, orgID).Scan(&stores, &staff)
		return
	}
	if s, f := caps(); s != 0 || f != 0 {
		t.Fatalf("a new business has caps %d/%d", s, f)
	}
	if err := setLimits(ctx, pool, orgID, 1, 10); err != nil {
		t.Fatal(err)
	}
	if s, f := caps(); s != 1 || f != 10 {
		t.Fatalf("caps %d/%d, want 1/10", s, f)
	}
	if err := setLimits(ctx, pool, orgID, 0, 0); err != nil {
		t.Fatal(err)
	}
	if s, f := caps(); s != 0 || f != 0 {
		t.Fatalf("caps %d/%d after clearing", s, f)
	}
	if err := setLimits(ctx, pool, "00000000-0000-0000-0000-000000000000", 1, 10); err == nil {
		t.Fatal("an unknown business was accepted")
	}
	for _, bad := range [][]string{{orgID, "1"}, {orgID, "x", "10"}, {orgID, "-1", "10"}} {
		if runLimits(bad) == nil {
			t.Fatalf("%v was accepted", bad)
		}
	}
}
