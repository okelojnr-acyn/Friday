package db

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// Two kernels starting at once apply a new migration exactly once, and a
// migrator never keeps a lock after it's done (it used to, behind
// PgBouncer's transaction pooling).
func TestConcurrentMigratorsApplyOnceAndLeaveNoLock(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set on CI")
		}
		t.Skip("KERNEL_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	dir := t.TempDir()
	table := fmt.Sprintf("core.migrate_race_%d", time.Now().UnixNano())
	name := fmt.Sprintf("9999_race_%d.sql", time.Now().UnixNano())
	sql := "CREATE TABLE " + table + " (id int); INSERT INTO " + table + " VALUES (1);"
	if err := os.WriteFile(filepath.Join(dir, name), []byte(sql), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Exec(ctx, "DROP TABLE IF EXISTS "+table)
		pool.Exec(ctx, "DELETE FROM core.schema_migrations WHERE filename = $1", name)
	})

	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for range 2 {
		wg.Add(1)
		go func() { defer wg.Done(); errs <- Migrate(ctx, pool, dir) }()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	var rows int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM "+table).Scan(&rows); err != nil || rows != 1 {
		t.Fatalf("applied %d times: %v", rows, err)
	}
	var held int
	// A leaked lock sits on an idle session; other test packages migrating
	// right now hold it only inside their own transactions. pg_locks and
	// pg_stat_activity aren't one snapshot, so a package committing between
	// the two reads looks "idle and holding" for an instant: a leak stays,
	// that clears, so look again for up to 2 s (flaked on CI 2026-12-24).
	for try := 0; try < 20; try++ {
		pool.QueryRow(ctx, `
			SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
			WHERE l.locktype = 'advisory' AND l.objid = 7302190411 % 4294967296 AND l.granted AND a.state = 'idle'`).Scan(&held)
		if held == 0 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if held != 0 {
		t.Fatalf("migrations lock still held by %d session(s)", held)
	}
}
