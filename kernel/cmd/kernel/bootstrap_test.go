package main

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/db"
)

// One owner, two businesses on one Friday (a supermarket and a restaurant):
// with Friday Host's key each is its own org, the owner is in both, and a
// retried bootstrap finds its own. Without a key it stays once per email.
func TestBootstrapOncePerBusiness(t *testing.T) {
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
	t.Setenv("MAX_ORGS", "1000000")
	stamp := time.Now().UnixNano()
	owner := fmt.Sprintf("two%d@x.test", stamp)
	shop, created, err := bootstrapKeyed(ctx, pool, "Duka Supermarket", owner, "", fmt.Sprintf("fh-a-%d", stamp))
	if err != nil || !created {
		t.Fatalf("first business: %v %v", created, err)
	}
	food, created, err := bootstrapKeyed(ctx, pool, "Duka Restaurant", owner, "", fmt.Sprintf("fh-b-%d", stamp))
	if err != nil || !created || food == shop {
		t.Fatalf("second business: %s %v %v (first %s)", food, created, err, shop)
	}
	var memberships int
	pool.QueryRow(ctx, `SELECT count(*) FROM core.memberships m JOIN core.users u ON u.id = m.user_id
		WHERE u.email = $1 AND m.role = 'owner'`, owner).Scan(&memberships)
	if memberships != 2 {
		t.Fatalf("owner of %d businesses, want 2", memberships)
	}
	if again, created, err := bootstrapKeyed(ctx, pool, "Duka Restaurant", owner, "", fmt.Sprintf("fh-b-%d", stamp)); err != nil || created || again != food {
		t.Fatalf("a retry: %s %v %v", again, created, err)
	}
	// No key (an older Friday Host): the email's first business, as before.
	if old, created, err := bootstrap(ctx, pool, "Anything", owner, ""); err != nil || created || old != shop {
		t.Fatalf("without a key: %s %v %v", old, created, err)
	}
}
