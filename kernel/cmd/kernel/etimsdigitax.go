package main

// `kernel etims-digitax <org id> <staff name> [off]`: Friday Host staff
// set DigiTax up for a business that asked them to (or hand it back with
// "off"). The API key and webhook secret are read from stdin, one per
// line, so they never sit in shell history or a process list. The
// business then sees "Managed by Friday Host" in Business settings >
// eTIMS; every change is in core.org_etims_log.

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/acyn-innovation/friday/kernel/internal/db"
	"github.com/acyn-innovation/friday/kernel/internal/org"
	"github.com/acyn-innovation/friday/kernel/internal/sealed"
)

func runEtimsDigitax(args []string) error {
	if len(args) < 2 || len(args) > 3 || (len(args) == 3 && args[2] != "off") || strings.TrimSpace(args[1]) == "" {
		return errors.New("usage: kernel etims-digitax <org id> <staff name> [off]   (key, then webhook secret, on stdin)")
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, envOr("DATABASE_URL", "postgres://friday:friday@localhost:5432/friday"))
	if err != nil {
		return fmt.Errorf("db connect: %w", err)
	}
	defer pool.Close()
	if len(args) == 3 {
		if err := org.ReleaseDigitax(ctx, pool, args[0], args[1]); err != nil {
			return err
		}
		fmt.Fprintf(os.Stderr, "%s: DigiTax handed back to the business\n", args[0])
		return nil
	}
	in := bufio.NewScanner(os.Stdin)
	var lines []string
	for len(lines) < 2 && in.Scan() {
		lines = append(lines, strings.TrimSpace(in.Text()))
	}
	if len(lines) < 2 {
		return errors.New("give the DigiTax API key and the webhook secret on stdin, one per line")
	}
	box, err := sealed.New(os.Getenv("FRIDAY_SECRETS_KEY"))
	if err != nil {
		return err
	}
	info, err := org.SetDigitaxManaged(ctx, pool, box, args[0], lines[0], lines[1], args[1], os.Getenv("ETIMS_AUTOMATION") == "1")
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "%s: DigiTax business %s (%s, %s), managed by Friday Host\n", args[0], info.BusinessID, info.TaxPIN, info.BranchName)
	return nil
}
