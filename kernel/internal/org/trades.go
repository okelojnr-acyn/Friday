package org

import (
	"context"
	"log"
	"sort"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// TradeApps: the apps each trade starts with (kernel preset) and usually
// uses (the Apps page suggests turning the rest off). Web3 is never on by
// default.
var TradeApps = map[string][]string{
	"shop":        {"crm", "invoicing", "inventory", "accounting", "minions"},
	"supermarket": {"crm", "invoicing", "inventory", "accounting", "minions"},
	"liquor":      {"crm", "invoicing", "inventory", "accounting", "minions"},
	"fashion":     {"crm", "invoicing", "inventory", "accounting", "minions"},
	"pharmacy":    {"crm", "invoicing", "inventory", "accounting", "minions"},
	// Restaurants, bars and places to stay: tables, kitchen, menu and rooms
	// in Hospitality; Inventory keeps only the stock (ingredients, drinks).
	"restaurant": {"crm", "invoicing", "hospitality", "inventory", "accounting", "minions"},
	"bar":        {"crm", "invoicing", "hospitality", "inventory", "accounting", "minions"},
	"hotel":      {"crm", "invoicing", "hospitality", "inventory", "accounting", "minions"},
	"guesthouse": {"crm", "invoicing", "hospitality", "inventory", "accounting", "minions"},
	"wholesale":  {"crm", "invoicing", "inventory", "accounting", "minions", "fleets"},
	"services":   {"crm", "invoicing", "projects", "accounting", "minions"},
	// Landlords and letting agents (Friday Host's "rentals"; its realty
	// website template also names "property" and "real estate").
	"rentals":     {"crm", "invoicing", "properties", "accounting", "minions"},
	"property":    {"crm", "invoicing", "properties", "accounting", "minions"},
	"real estate": {"crm", "invoicing", "properties", "accounting", "minions"},
	// Boat, jetski and bike hire: machines in Fleets, packages sold as
	// Inventory service items (the voyage template's "boat hire", "water sports").
	"hire":         {"crm", "invoicing", "inventory", "fleets", "accounting", "minions"},
	"boat hire":    {"crm", "invoicing", "inventory", "fleets", "accounting", "minions"},
	"water sports": {"crm", "invoicing", "inventory", "fleets", "accounting", "minions"},
	"ngo":          {"crm", "invoicing", "projects", "accounting", "minions"},
	"other":        {"crm", "invoicing", "projects", "inventory", "accounting", "minions", "fleets"},
}

// Trades: what the Apps page offers to choose, in order (Friday Host's
// onboarding list; the aliases above stay valid but aren't offered).
var Trades = []struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}{
	{"shop", "Shop or kiosk"},
	{"supermarket", "Supermarket or minimart"},
	{"liquor", "Wines and spirits"},
	{"wholesale", "Wholesale or distribution"},
	{"fashion", "Fashion and clothing"},
	{"pharmacy", "Pharmacy or vet shop"},
	{"restaurant", "Restaurant, café or bar"},
	{"hotel", "Hotel, guesthouse or short stays"},
	{"services", "Services and bookings"},
	{"rentals", "Rentals and property"},
	{"hire", "Boat, bike or equipment hire"},
	{"ngo", "NGO or community group"},
	{"other", "Something else"},
}

// KnownTrade is trade if Friday knows it, else "other": a new onboarding
// answer must never leave a business with every app on.
func KnownTrade(trade string) string {
	if _, ok := TradeApps[trade]; ok {
		return trade
	}
	return "other"
}

// Needs: the apps whose API an app's own screens use (the till's product
// list, a salesperson, rent bills...). An app that's off stays reachable
// while an app that needs it is on; it just isn't shown.
var Needs = map[string][]string{
	"invoicing":   {"inventory", "minions"},   // the till's products; who sold
	"inventory":   {"invoicing"},              // online orders; paying suppliers
	"crm":         {"invoicing"},              // its customers live in Invoicing
	"minions":     {"projects"},               // tasks on the staff app
	"projects":    {"minions"},                // spending on a project
	"fleets":      {"inventory"},              // hire packages
	"properties":  {"invoicing"},              // rent bills
	"hospitality": {"inventory", "invoicing"}, // the menu; bills paid at the till
}

// Always: reachable for every business, whatever is on: invoicing (sales,
// customers, tax) and minions (the team, approvals) are Friday's base.
var Always = []string{"invoicing", "minions"}

// Reachable: the apps whose API this business may use: those on, the
// base, and everything they need.
func Reachable(on []string) map[string]bool {
	return withNeeds(append(append([]string{}, Always...), on...))
}

// withNeeds: apps and, in turn, everything they need.
func withNeeds(apps []string) map[string]bool {
	out := map[string]bool{}
	var add func(string)
	add = func(a string) {
		if out[a] {
			return
		}
		out[a] = true
		for _, n := range Needs[a] {
			add(n)
		}
	}
	for _, a := range apps {
		add(a)
	}
	return out
}

// NeededBy: the apps that are on and use `app` themselves (the Apps
// page says it stays reachable for them).
func NeededBy(app string, on []string) []string {
	by := []string{}
	for _, a := range on {
		for _, n := range Needs[a] {
			if n == app && a != app {
				by = append(by, a)
			}
		}
	}
	sort.Strings(by)
	return by
}

// AppsOn answers which apps a business may reach, cached briefly: the
// gateway asks on every request.
type AppsOn struct {
	Pool *pgxpool.Pool
	mu   sync.Mutex
	seen map[string]appsSeen
}

type appsSeen struct {
	reach map[string]bool
	at    time.Time
}

// shortcut: 30 s per kernel process; a change made by another kernel (or
// the preset command) shows here within that time.
const appsOnFor = 30 * time.Second

// Reaches: whether this business may use app's API. A database error
// lets the request through: a hidden app must never take Friday down.
func (a *AppsOn) Reaches(ctx context.Context, orgID, app string) bool {
	a.mu.Lock()
	s, ok := a.seen[orgID]
	a.mu.Unlock()
	if !ok || time.Since(s.at) > appsOnFor {
		on, err := InstalledApps(ctx, a.Pool, orgID)
		if err != nil {
			log.Printf("apps on for %s: %v (letting the request through)", orgID, err)
			return true
		}
		s = appsSeen{reach: Reachable(on), at: time.Now()}
		a.mu.Lock()
		if a.seen == nil {
			a.seen = map[string]appsSeen{}
		}
		a.seen[orgID] = s
		a.mu.Unlock()
	}
	return s.reach[app]
}

// Forget drops what's cached for a business (its apps just changed).
func (a *AppsOn) Forget(orgID string) {
	if a == nil {
		return
	}
	a.mu.Lock()
	delete(a.seen, orgID)
	a.mu.Unlock()
	AccessChanged(orgID)
}

// GussReadable is the apps of `on` that Guss's access lets it read.
func GussReadable(on []string, access map[string]string) []string {
	out := []string{}
	for _, app := range on {
		if lvl := access[app]; lvl == "read" || lvl == "write" {
			out = append(out, app)
		}
	}
	return out
}

// OnAppsTurnedOn is told which apps a business just turned on (an app's
// switch, or its business type's apps). main wires it to Guss: an app the
// owner never decided about lets Guss read it (guss.ReadNewApps).
var OnAppsTurnedOn func(orgID string, apps []string)

func appsTurnedOn(orgID string, apps []string) {
	if f := OnAppsTurnedOn; f != nil && len(apps) > 0 {
		go f(orgID, apps)
	}
}

// OnAccessChange is told when what people in a business may do changes:
// its apps (Forget), someone's role, jobs or membership. Guss keeps each
// person's buttons and is told to read them again (main wires it to
// guss.Handlers.AccessChanged), so it never has to poll for them.
var OnAccessChange func(orgID string)

// AccessChanged calls OnAccessChange, if it's set. Never blocks the request.
func AccessChanged(orgID string) {
	if f := OnAccessChange; f != nil {
		go f(orgID)
	}
}

// InstalledApps: the apps a business has on, by name.
func InstalledApps(ctx context.Context, pool *pgxpool.Pool, orgID string) ([]string, error) {
	rows, err := pool.Query(ctx, `SELECT app_name FROM core.app_installs WHERE org_id = $1 ORDER BY app_name`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	apps := []string{}
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		apps = append(apps, n)
	}
	return apps, rows.Err()
}
