// Package sampledata fills a trial business with sample data and removes
// exactly that data again (docs/PLAN-TRIAL-SAMPLE-DATA.md).
//
// The seed goes through Friday's own API as the signed-in owner, so stock,
// books and reports follow as for a real shop. Which rows it made is found
// generically: every app table with an org_id is read before the seed and
// again once the org's events are delivered; the new primary keys are the
// samples. Removal deletes those rows (retrying the order until foreign
// keys allow it) and keeps any row the business's own records now use.
package sampledata

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Seeder makes the samples for the business's trade through the API,
// authorised as the caller.
type Seeder func(ctx context.Context, trade, authorization string) error

type Handler struct {
	Pool   *pgxpool.Pool
	Seed   Seeder
	Claims func(*http.Request) (orgID, role, via string, ok bool)
	// How long the seed's events may take to be delivered (default 60 s).
	Settle time.Duration
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// asOrg runs fn in a transaction as the business, so the apps' RLS policies
// (org_id = current_setting('app.current_org_id', true)::uuid) see it. Read
// straight from the pool, a connection that ran set_config(..., true) before
// holds '' there, and ''::uuid fails the whole query (shared box, 2026-12-23).
func asOrg(ctx context.Context, pool *pgxpool.Pool, org string, fn func(q querier) error) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT set_config('app.current_org_id', $1, true)`, org); err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

type table struct {
	name string   // "schema"."table", quoted
	key  string   // ROW(pk columns)::text
	pk   []string // unquoted, for errors
}

func quote(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }

// tables lists every app table with an org_id and a primary key, plus the
// kernel's event queue. Other core tables (members, keys, settings) are
// never touched.
func tables(ctx context.Context, q querier) ([]table, error) {
	rows, err := q.Query(ctx, `
		SELECT n.nspname, c.relname,
		       (SELECT array_agg(a.attname ORDER BY array_position(i.indkey, a.attnum))
		          FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
		         WHERE i.indrelid = c.oid AND i.indisprimary)
		  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		 WHERE c.relkind = 'r'
		   AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
		   AND (n.nspname <> 'core' OR c.relname = 'event_deliveries')
		   AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
		 ORDER BY 1, 2`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []table
	for rows.Next() {
		var s, t string
		var pk []string
		if err := rows.Scan(&s, &t, &pk); err != nil {
			return nil, err
		}
		if len(pk) == 0 {
			continue // shortcut: a table without a primary key can't be tracked; none exists today (2026-12-18)
		}
		cols := make([]string, len(pk))
		for i, c := range pk {
			cols[i] = quote(c)
		}
		out = append(out, table{name: quote(s) + "." + quote(t), key: "ROW(" + strings.Join(cols, ", ") + ")::text", pk: pk})
	}
	return out, rows.Err()
}

// snapshot is every row key of the org, per table.
func snapshot(ctx context.Context, q querier, ts []table, org string) (map[string]map[string]bool, error) {
	out := make(map[string]map[string]bool, len(ts))
	for _, t := range ts {
		rows, err := q.Query(ctx, fmt.Sprintf(`SELECT %s FROM %s WHERE org_id = $1`, t.key, t.name), org)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", t.name, err)
		}
		keys := map[string]bool{}
		for rows.Next() {
			var k string
			if err := rows.Scan(&k); err != nil {
				rows.Close()
				return nil, err
			}
			keys[k] = true
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
		out[t.name] = keys
	}
	return out, nil
}

// added is what `after` has that `before` hasn't.
func added(before, after map[string]map[string]bool) map[string][]string {
	out := map[string][]string{}
	for name, keys := range after {
		for k := range keys {
			if !before[name][k] {
				out[name] = append(out[name], k)
			}
		}
	}
	return out
}

// pending counts the org's events not yet delivered: in each app's outbox
// and in the kernel's queue (deliveries scheduled for later don't count).
func pending(ctx context.Context, q querier, org string) (int, error) {
	rows, err := q.Query(ctx, `
		SELECT quote_ident(n.nspname) || '.event_outbox' FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE c.relkind = 'r' AND c.relname = 'event_outbox'`)
	if err != nil {
		return 0, err
	}
	var outboxes []string
	for rows.Next() {
		var s string
		if rows.Scan(&s) == nil {
			outboxes = append(outboxes, s)
		}
	}
	rows.Close()
	parts := []string{`SELECT count(*) FROM core.event_deliveries WHERE org_id::text = $1 AND delivered_at IS NULL
		AND (scheduled_for IS NULL OR scheduled_for <= now())`}
	for _, o := range outboxes {
		parts = append(parts, `SELECT count(*) FROM `+o+` WHERE org_id::text = $1 AND delivered_at IS NULL`)
	}
	n := 0
	r, err := q.Query(ctx, strings.Join(parts, " UNION ALL "), org)
	if err != nil {
		return 0, err
	}
	defer r.Close()
	for r.Next() {
		var c int
		if err := r.Scan(&c); err != nil {
			return 0, err
		}
		n += c
	}
	return n, r.Err()
}

// remove deletes the listed rows of the org in one transaction. A row that
// can't go because another row still points at it waits for the next pass;
// what's left when a pass deletes nothing is kept (the business's own
// records use it). Returns how many rows were deleted and kept.
func remove(ctx context.Context, pool *pgxpool.Pool, org string, rows map[string][]string) (deleted, kept int, err error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return 0, 0, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT set_config('app.current_org_id', $1, true)`, org); err != nil {
		return 0, 0, err
	}
	ts, err := tables(ctx, tx)
	if err != nil {
		return 0, 0, err
	}
	byName := map[string]table{}
	for _, t := range ts {
		byName[t.name] = t
	}
	left := map[string][]string{}
	for name, keys := range rows {
		if _, ok := byName[name]; ok && len(keys) > 0 {
			left[name] = keys
		}
	}
	try := func(t table, keys []string) (int, error) {
		if _, err := tx.Exec(ctx, `SAVEPOINT s`); err != nil {
			return 0, err
		}
		tag, err := tx.Exec(ctx, fmt.Sprintf(`DELETE FROM %s WHERE org_id = $1 AND %s = ANY($2)`, t.name, t.key), org, keys)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23503" { // still referenced
			_, rerr := tx.Exec(ctx, `ROLLBACK TO SAVEPOINT s`)
			return -1, rerr
		}
		if err != nil {
			return 0, err
		}
		_, err = tx.Exec(ctx, `RELEASE SAVEPOINT s`)
		return int(tag.RowsAffected()), err
	}
	for progress := true; progress && len(left) > 0; {
		progress = false
		for name, keys := range left {
			n, err := try(byName[name], keys)
			if err != nil {
				return 0, 0, err
			}
			if n >= 0 { // the whole table's samples went at once
				deleted += n
				delete(left, name)
				progress = true
				continue
			}
			var still []string // one by one: some rows may be held by the business's own
			for _, k := range keys {
				n, err := try(byName[name], []string{k})
				if err != nil {
					return 0, 0, err
				}
				if n < 0 {
					still = append(still, k)
				} else {
					deleted += n
				}
			}
			if len(still) < len(keys) {
				progress = true
			}
			left[name] = still
		}
	}
	for _, keys := range left {
		kept += len(keys)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM core.sample_rows WHERE org_id = $1`, org); err != nil {
		return 0, 0, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM core.sample_data WHERE org_id = $1`, org); err != nil {
		return 0, 0, err
	}
	return deleted, kept, tx.Commit(ctx)
}

// hasRealActivity: a business that already sells, or files with eTIMS,
// never gets samples mixed into its books.
func hasRealActivity(ctx context.Context, pool querier, org string) (string, error) {
	var etims bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM core.org_etims WHERE org_id = $1 AND enabled)`, org).Scan(&etims); err != nil {
		return "", err
	}
	if etims {
		return "eTIMS is switched on for this business, so sample sales could reach KRA", nil
	}
	var hasInvoicing bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('invoicing.invoices') IS NOT NULL`).Scan(&hasInvoicing); err != nil {
		return "", err
	}
	if hasInvoicing {
		var sold bool
		if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM invoicing.invoices WHERE org_id = $1)`, org).Scan(&sold); err != nil {
			return "", err
		}
		if sold {
			return "this business already has sales or invoices; samples would mix into its books", nil
		}
	}
	return "", nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (h *Handler) owner(w http.ResponseWriter, r *http.Request) (string, bool) {
	org, role, via, ok := h.Claims(r)
	if !ok || via != "" || role != "owner" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "only the business's owner can add or remove sample data"})
		return "", false
	}
	return org, true
}

// Status serves GET /orgs/sample-data: whether samples are on, and whether
// the card offering them should show.
func (h *Handler) Status(w http.ResponseWriter, r *http.Request) {
	org, role, _, ok := h.Claims(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "sign in"})
		return
	}
	var state string
	err := h.Pool.QueryRow(r.Context(), `SELECT state FROM core.sample_data WHERE org_id = $1`, org).Scan(&state)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "couldn't read sample data"})
		return
	}
	offer := false
	if state == "" && role == "owner" {
		var why string
		err := asOrg(r.Context(), h.Pool, org, func(q querier) (err error) {
			why, err = hasRealActivity(r.Context(), q, org)
			return err
		})
		if err != nil {
			log.Printf("sample data %s: status: %v", org, err)
		}
		offer = err == nil && why == ""
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": state, "offer": offer})
}

// Create serves POST /orgs/sample-data.
func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	org, ok := h.owner(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	tag, err := h.Pool.Exec(ctx, `INSERT INTO core.sample_data (org_id, state) VALUES ($1, 'seeding') ON CONFLICT DO NOTHING`, org)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "couldn't start"})
		return
	}
	if tag.RowsAffected() == 0 {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "sample data is already on (or being added)"})
		return
	}
	n, err := h.seed(ctx, org, r.Header.Get("Authorization"))
	if err != nil {
		var refused refusal
		if errors.As(err, &refused) {
			writeJSON(w, http.StatusConflict, map[string]string{"error": string(refused)})
			return
		}
		log.Printf("sample data %s: %v", org, err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "couldn't add the sample data; nothing was kept, try again"})
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"state": "on", "rows": n})
}

type refusal string

func (r refusal) Error() string { return string(r) }

// seed runs with core.sample_data at 'seeding'. On any failure it removes
// what it made and clears the state, so the business is as it was.
func (h *Handler) seed(ctx context.Context, org, authorization string) (n int, err error) {
	// Detached from the request: a closed browser tab mustn't leave half a seed.
	ctx = context.WithoutCancel(ctx)
	var made map[string][]string
	defer func() {
		if err == nil {
			return
		}
		if made != nil {
			if _, _, rerr := remove(ctx, h.Pool, org, made); rerr != nil {
				log.Printf("sample data %s: undo failed: %v", org, rerr)
			}
		}
		_, _ = h.Pool.Exec(ctx, `DELETE FROM core.sample_data WHERE org_id = $1`, org)
	}()
	var why string
	var ts []table
	var before map[string]map[string]bool
	if err := asOrg(ctx, h.Pool, org, func(q querier) (err error) {
		if why, err = hasRealActivity(ctx, q, org); err != nil || why != "" {
			return err
		}
		if ts, err = tables(ctx, q); err != nil {
			return err
		}
		before, err = snapshot(ctx, q, ts, org)
		return err
	}); err != nil {
		return 0, err
	}
	if why != "" {
		return 0, refusal(why)
	}
	diff := func() error {
		return asOrg(ctx, h.Pool, org, func(q querier) error {
			after, err := snapshot(ctx, q, ts, org)
			if err != nil {
				return err
			}
			made = added(before, after)
			return nil
		})
	}
	var trade string
	if err := h.Pool.QueryRow(ctx, `SELECT trade FROM core.orgs WHERE id = $1`, org).Scan(&trade); err != nil {
		return 0, err
	}
	seedErr := h.Seed(ctx, trade, authorization)
	// Whatever the seed reached, wait for its events, then list what it made.
	settle := h.Settle
	if settle == 0 {
		settle = 60 * time.Second
	}
	deadline := time.Now().Add(settle)
	for {
		var p int
		err := asOrg(ctx, h.Pool, org, func(q querier) (err error) {
			p, err = pending(ctx, q, org)
			return err
		})
		if err != nil {
			return 0, err
		}
		if p == 0 {
			break
		}
		if time.Now().After(deadline) {
			// Undelivered events are in the list too, so removing it cancels them.
			if err := diff(); err != nil {
				return 0, err
			}
			return 0, fmt.Errorf("%d events still undelivered after %s", p, settle)
		}
		time.Sleep(500 * time.Millisecond)
	}
	if err := diff(); err != nil {
		return 0, err
	}
	var off errOff
	if errors.As(seedErr, &off) {
		return 0, refusal("turn on " + strings.Split(off.path+"//", "/")[2] + " first (Apps & integrations), then add the samples")
	}
	if seedErr != nil {
		return 0, seedErr
	}
	tx, err := h.Pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT set_config('app.current_org_id', $1, true)`, org); err != nil {
		return 0, err
	}
	var keys [][]any
	for name, ks := range made {
		for _, k := range ks {
			keys = append(keys, []any{org, name, k})
		}
	}
	if _, err := tx.CopyFrom(ctx, pgx.Identifier{"core", "sample_rows"}, []string{"org_id", "table_name", "row_key"}, pgx.CopyFromRows(keys)); err != nil {
		return 0, err
	}
	// Never filed with eTIMS (invoicing 0034); the seed refused while eTIMS was on.
	if inv := made[`"invoicing"."invoices"`]; len(inv) > 0 {
		if _, err := tx.Exec(ctx, `UPDATE invoicing.invoices SET etims_status = 'sample' WHERE org_id = $1 AND ROW(id)::text = ANY($2)`, org, inv); err != nil {
			return 0, err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE core.sample_data SET state = 'on' WHERE org_id = $1`, org); err != nil {
		return 0, err
	}
	return len(keys), tx.Commit(ctx)
}

// Delete serves DELETE /orgs/sample-data.
func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	org, ok := h.owner(w, r)
	if !ok {
		return
	}
	ctx := context.WithoutCancel(r.Context())
	var state string
	if err := h.Pool.QueryRow(ctx, `SELECT state FROM core.sample_data WHERE org_id = $1`, org).Scan(&state); err != nil || state != "on" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "there's no sample data to remove"})
		return
	}
	rows := map[string][]string{}
	r2, err := h.Pool.Query(ctx, `SELECT table_name, row_key FROM core.sample_rows WHERE org_id = $1`, org)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "couldn't read the sample list"})
		return
	}
	for r2.Next() {
		var t, k string
		if r2.Scan(&t, &k) == nil {
			rows[t] = append(rows[t], k)
		}
	}
	r2.Close()
	deleted, kept, err := remove(ctx, h.Pool, org, rows)
	if err != nil {
		log.Printf("sample data %s: remove: %v", org, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "couldn't remove the sample data; nothing changed, try again"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted, "kept": kept})
}
