package main

// `kernel limits <org id> <max stores> <max staff>`: Friday Host sets a
// Friday Cloud business's plan caps (one store, 10 staff). 0 means no cap,
// which is also how an own server's business, or Friday Host itself, runs.

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/db"
)

func runLimits(args []string) error {
	if len(args) != 3 {
		return errors.New("usage: kernel limits <org id> <max stores> <max staff> (0 = no cap)")
	}
	stores, err1 := strconv.Atoi(args[1])
	staff, err2 := strconv.Atoi(args[2])
	if err1 != nil || err2 != nil || stores < 0 || staff < 0 {
		return errors.New("max stores and max staff are whole numbers from 0")
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, envOr("DATABASE_URL", "postgres://friday:friday@localhost:5432/friday"))
	if err != nil {
		return fmt.Errorf("db connect: %w", err)
	}
	defer pool.Close()
	if err := setLimits(ctx, pool, args[0], stores, staff); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "%s: max stores %d, max staff %d\n", args[0], stores, staff)
	return nil
}

func setLimits(ctx context.Context, pool *pgxpool.Pool, orgID string, stores, staff int) error {
	tag, err := pool.Exec(ctx, `UPDATE core.orgs SET max_stores = $2, max_staff = $3 WHERE id::text = $1`, orgID, stores, staff)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("no organisation %s", orgID)
	}
	return nil
}
