// Package org handles the apps-catalog: which apps exist in this
// deployment (seeded from the registry) and which ones a given org has
// enabled. This is what the home-screen launcher and the "Apps" settings
// screen both read from.
package org

import (
	"context"
	"encoding/json"
	"github.com/jackc/pgx/v5/pgconn"
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
	"github.com/acyn-innovation/friday/kernel/internal/registry"
)

type Catalog struct {
	Pool *pgxpool.Pool
	Apps []registry.App
	// On is told when a business's apps change (the gateway's cache).
	On *AppsOn
}

// SeedApps upserts the registry's app list into core.apps so the catalog
// table always reflects what's actually deployed, even after a redeploy
// adds or removes an app.
func (c *Catalog) SeedApps(ctx context.Context) error {
	for _, a := range c.Apps {
		if _, err := c.Pool.Exec(ctx, `
			INSERT INTO core.apps (name, label, description, icon, category)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (name) DO UPDATE SET
				label = EXCLUDED.label,
				description = EXCLUDED.description,
				icon = EXCLUDED.icon,
				category = EXCLUDED.category
		`, a.Name, a.Label, a.Description, a.Icon, a.Category); err != nil {
			return err
		}
	}
	return nil
}

type appView struct {
	Name        string `json:"name"`
	Label       string `json:"label"`
	Description string `json:"description"`
	Icon        string `json:"icon"`
	Category    string `json:"category"`
	Installed   bool   `json:"installed"`
	// Usual: the business's trade uses it; null when the trade isn't known.
	Usual *bool `json:"usual"`
	// NeededBy: apps that are on and use this one (it stays reachable
	// for them when it's off).
	NeededBy []string `json:"needed_by"`
}

func (c *Catalog) List(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	rows, err := c.Pool.Query(r.Context(), `
		SELECT a.name, a.label, a.description, a.icon, a.category,
		       (ai.org_id IS NOT NULL) AS installed
		FROM core.apps a
		LEFT JOIN core.app_installs ai
		  ON ai.app_name = a.name AND ai.org_id = $1
		ORDER BY a.category, a.label
	`, claims.OrgID)
	if err != nil {
		http.Error(w, "db error", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	// []appView{}, not var apps []appView -- a nil slice encodes as JSON
	// `null`, which would crash any frontend list.map() call (see the
	// identical bug this fixed in internal/integrations/integrations.go's
	// List). Every app is always seeded at startup so this can't happen
	// in practice today, but the fix costs nothing and the failure mode
	// if it ever did is a silently-stuck loading spinner, not an error.
	apps := []appView{}
	var on []string
	for rows.Next() {
		var a appView
		if err := rows.Scan(&a.Name, &a.Label, &a.Description, &a.Icon, &a.Category, &a.Installed); err != nil {
			http.Error(w, "db error", http.StatusInternalServerError)
			return
		}
		if a.Installed {
			on = append(on, a.Name)
		}
		apps = append(apps, a)
	}
	rows.Close()
	var trade string
	if err := c.Pool.QueryRow(r.Context(), `SELECT trade FROM core.orgs WHERE id = $1`, claims.OrgID).Scan(&trade); err != nil {
		http.Error(w, "db error", http.StatusInternalServerError)
		return
	}
	usual := map[string]bool{}
	for _, a := range TradeApps[trade] {
		usual[a] = true
	}
	for i := range apps {
		if trade != "" {
			u := usual[apps[i].Name]
			apps[i].Usual = &u
		}
		apps[i].NeededBy = NeededBy(apps[i].Name, on)
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(apps)
}

func (c *Catalog) SetInstalled(installed bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, ok := auth.FromContext(r.Context())
		if !ok {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if !(claims.Role == "owner" || claims.Role == "admin") {
			http.Error(w, "requires admin or owner", http.StatusForbidden)
			return
		}
		appName := r.PathValue("app")
		if !c.known(appName) {
			http.Error(w, "no such app", http.StatusNotFound)
			return
		}

		var err error
		if installed {
			var tag pgconn.CommandTag
			tag, err = c.Pool.Exec(r.Context(), `
				INSERT INTO core.app_installs (org_id, app_name) VALUES ($1, $2)
				ON CONFLICT DO NOTHING
			`, claims.OrgID, appName)
			if err == nil && tag.RowsAffected() == 1 {
				appsTurnedOn(claims.OrgID, []string{appName})
			}
		} else {
			_, err = c.Pool.Exec(r.Context(), `
				DELETE FROM core.app_installs WHERE org_id = $1 AND app_name = $2
			`, claims.OrgID, appName)
		}
		if err != nil {
			http.Error(w, "db error", http.StatusInternalServerError)
			return
		}
		c.On.Forget(claims.OrgID)
		w.WriteHeader(http.StatusNoContent)
	}
}

func (c *Catalog) known(name string) bool {
	for _, a := range c.Apps {
		if a.Name == name {
			return true
		}
	}
	return false
}

// Trade (GET /orgs/trade): what the business does, and the choices.
func (c *Catalog) Trade(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	var trade string
	var managed bool
	if err := c.Pool.QueryRow(r.Context(), `SELECT trade, trade_managed FROM core.orgs WHERE id = $1`, claims.OrgID).Scan(&trade, &managed); err != nil {
		http.Error(w, "db error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	// managed: Friday Host sets the type; Friday shows it read-only.
	json.NewEncoder(w).Encode(map[string]any{"trade": trade, "trades": Trades, "managed": managed})
}

// SetTrade (PUT /orgs/trade {"trade": "pharmacy"}): owners and admins.
// It turns no app off (the Apps page then suggests which). With
// "turn_on": true it turns on the trade's apps that are off (a supermarket
// that becomes a restaurant gets Hospitality, and Guss its buttons) and
// answers {"trade", "turned_on": [...]}; without it, 204 as before.
// "managed": true is Friday Host setting it: the type is Friday Host's from
// then on (a change from Friday itself is refused). "exact": true (Friday
// Host, while the business is still trying things out) also turns off the
// apps the new type doesn't use and answers "turned_off".
func (c *Catalog) SetTrade(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if !(claims.Role == "owner" || claims.Role == "admin") {
		http.Error(w, "requires admin or owner", http.StatusForbidden)
		return
	}
	var in struct {
		Trade   string `json:"trade"`
		TurnOn  bool   `json:"turn_on"`
		Managed bool   `json:"managed"`
		Exact   bool   `json:"exact"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		http.Error(w, "send {\"trade\": \"...\"}", http.StatusBadRequest)
		return
	}
	if _, ok := TradeApps[in.Trade]; !ok {
		http.Error(w, "unknown trade", http.StatusBadRequest)
		return
	}
	var managed bool
	if err := c.Pool.QueryRow(r.Context(), `SELECT trade_managed FROM core.orgs WHERE id = $1`, claims.OrgID).Scan(&managed); err != nil {
		http.Error(w, "db error", http.StatusInternalServerError)
		return
	}
	if managed && !in.Managed {
		http.Error(w, "change the business type in Friday Host (Settings, Business type)", http.StatusConflict)
		return
	}
	if _, err := c.Pool.Exec(r.Context(), `UPDATE core.orgs SET trade = $2, trade_managed = trade_managed OR $3 WHERE id = $1`, claims.OrgID, in.Trade, in.Managed); err != nil {
		http.Error(w, "db error", http.StatusInternalServerError)
		return
	}
	off := []string{}
	if in.Exact && in.Managed {
		rows, err := c.Pool.Query(r.Context(), `DELETE FROM core.app_installs WHERE org_id = $1 AND NOT (app_name = ANY($2)) RETURNING app_name`, claims.OrgID, TradeApps[in.Trade])
		if err != nil {
			http.Error(w, "db error", http.StatusInternalServerError)
			return
		}
		for rows.Next() {
			var a string
			if rows.Scan(&a) == nil {
				off = append(off, a)
			}
		}
		rows.Close()
		c.On.Forget(claims.OrgID)
	}
	if !in.TurnOn {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	on := []string{}
	for _, app := range TradeApps[in.Trade] {
		if !c.known(app) {
			continue
		}
		tag, err := c.Pool.Exec(r.Context(), `INSERT INTO core.app_installs (org_id, app_name) VALUES ($1, $2) ON CONFLICT DO NOTHING`, claims.OrgID, app)
		if err != nil {
			http.Error(w, "db error", http.StatusInternalServerError)
			return
		}
		if tag.RowsAffected() == 1 {
			on = append(on, app)
		}
	}
	appsTurnedOn(claims.OrgID, on)
	c.On.Forget(claims.OrgID)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"trade": in.Trade, "turned_on": on, "turned_off": off})
}
