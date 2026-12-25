package sampledata

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"slices"
)

// realTables are the records an owner makes for a business: what it sells,
// rents, books or invoices. One that isn't a sample settles the business
// (Friday Host locks its business type then; system/dev/PLAN-BUSINESS-TYPE.md).
var realTables = []string{
	`"invoicing"."invoices"`, `"inventory"."products"`, `"inventory"."shop_orders"`, `"hospitality"."menu_items"`,
	`"hospitality"."orders"`, `"hospitality"."bookings"`, `"properties"."units"`, `"fleets"."vehicles"`,
	`"fleets"."hires"`, `"projects"."projects"`,
}

// realRecord names the first records table where the org has a row the
// sample seed didn't make, or "" when it has none.
func realRecord(ctx context.Context, q querier, org string) (string, error) {
	ts, err := tables(ctx, q)
	if err != nil {
		return "", err
	}
	for _, t := range ts {
		if !slices.Contains(realTables, t.name) {
			continue
		}
		var found bool
		err := q.QueryRow(ctx, fmt.Sprintf(`SELECT EXISTS (SELECT 1 FROM %s x WHERE x.org_id = $1 AND %s NOT IN
			(SELECT row_key FROM core.sample_rows WHERE org_id = $1 AND table_name = $2))`, t.name, "ROW("+keyCols(t)+")::text"), org, t.name).Scan(&found)
		if err != nil {
			return "", fmt.Errorf("%s: %w", t.name, err)
		}
		if found {
			return t.name, nil
		}
	}
	return "", nil
}

func keyCols(t table) string {
	out := ""
	for i, c := range t.pk {
		if i > 0 {
			out += ", "
		}
		out += "x." + quote(c)
	}
	return out
}

// RealData serves GET /orgs/real-data: whether the business has records of
// its own (not samples), for Friday Host's business-type lock.
func (h *Handler) RealData(w http.ResponseWriter, r *http.Request) {
	org, _, _, ok := h.Claims(r)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "sign in"})
		return
	}
	var what string
	err := asOrg(r.Context(), h.Pool, org, func(q querier) (err error) {
		what, err = realRecord(r.Context(), q, org)
		return err
	})
	if err != nil {
		log.Printf("real data %s: %v", org, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "couldn't check the records"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"real": what != "", "table": what})
}
