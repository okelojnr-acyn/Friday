package sampledata

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

// errOff: the app answered that it's off or not installed for this business.
type errOff struct{ path string }

func (e errOff) Error() string { return e.path + ": app is off" }

func call(ctx context.Context, base, authorization, method, path string, body, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", authorization)
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusForbidden {
		return errOff{path}
	}
	if resp.StatusCode >= 300 {
		return fmt.Errorf("%s %s: %d %.300s", method, path, resp.StatusCode, raw)
	}
	if out != nil && len(raw) > 0 {
		return json.Unmarshal(raw, out)
	}
	return nil
}

type product struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	PriceCents int64  `json:"price_cents"`
	CostCents  int64  `json:"cost_cents"`
}

// TradeSeeder fills a business for its trade (core.orgs.trade) through the
// kernel at base (itself), as the caller: a restaurant gets a menu and
// tables, a landlord buildings, units and tenants, anyone else a shop.
// Every sale is cash (never M-Pesa, cards or eTIMS), and no customer or
// tenant has an email or phone, so nothing reaches a real person.
func TradeSeeder(base string) Seeder {
	return func(ctx context.Context, trade, authorization string) error {
		api := func(method, path string, body, out any) error {
			return call(ctx, base, authorization, method, path, body, out)
		}
		switch trade {
		case "restaurant", "bar", "hotel", "guesthouse":
			return seedRestaurant(api)
		case "rentals", "property":
			return seedLandlord(api)
		}
		return seedShop(api)
	}
}

type apiFunc func(method, path string, body, out any) error

// seedShop is the old public demo's shop (deploy/demo/seed.py).
func seedShop(api apiFunc) error {
	// Shelf prices include VAT (the Kenyan default the preset sets).
	type p struct {
		name, cat   string
		price, cost int64
		qty         int
	}
	products := []p{
		{"Unga wa Ugali 2kg", "Flour & grains", 21000, 17500, 60},
		{"Rice Pishori 1kg", "Flour & grains", 22000, 18000, 45},
		{"Sugar 1kg", "Flour & grains", 18500, 15500, 50},
		{"Cooking Oil 1L", "Cooking", 32000, 26500, 30},
		{"Milk 500ml", "Dairy", 6500, 5200, 80},
		{"Yoghurt 500ml", "Dairy", 13000, 10000, 24},
		{"Bread 400g", "Bakery", 6500, 5200, 40},
		{"Eggs (tray of 30)", "Fresh", 48000, 42000, 12},
		{"Tomatoes 1kg", "Fresh", 12000, 8000, 25},
		{"Bar Soap 800g", "Household", 25000, 20000, 30},
		{"Tissue (10 rolls)", "Household", 52000, 44000, 15},
		{"Soda 500ml", "Drinks", 7000, 5000, 96},
	}
	var bulk []map[string]any
	for _, x := range products {
		bulk = append(bulk, map[string]any{"name": x.name, "category": x.cat, "price_cents": x.price, "cost_cents": x.cost,
			"on_hand_qty": x.qty, "reorder_point": max(5, x.qty/5)})
	}
	var made []product
	if err := api("POST", "/api/inventory/products/bulk", map[string]any{"products": bulk}, &made); err != nil {
		return err
	}
	by := map[string]product{}
	for _, m := range made {
		by[m.Name] = m
	}
	if err := api("POST", "/api/invoicing/pos/registers", map[string]any{"name": "Till 1"}, nil); err != nil {
		return err
	}
	type line struct {
		name string
		qty  int64
	}
	sales := [][]line{
		{{"Unga wa Ugali 2kg", 2}, {"Sugar 1kg", 1}, {"Milk 500ml", 4}},
		{{"Bread 400g", 2}, {"Milk 500ml", 2}},
		{{"Cooking Oil 1L", 1}, {"Rice Pishori 1kg", 2}, {"Tomatoes 1kg", 1}},
		{{"Soda 500ml", 6}},
		{{"Eggs (tray of 30)", 1}, {"Bread 400g", 1}},
		{{"Bar Soap 800g", 2}, {"Tissue (10 rolls)", 1}},
		{{"Yoghurt 500ml", 3}, {"Soda 500ml", 2}},
	}
	for i, ls := range sales {
		var total int64
		var lines []map[string]any
		for _, l := range ls {
			pr, ok := by[l.name]
			if !ok {
				return fmt.Errorf("product %q wasn't made", l.name)
			}
			total += pr.PriceCents * l.qty
			lines = append(lines, map[string]any{"description": l.name, "quantity": l.qty, "unit_price_cents": pr.PriceCents,
				"product_id": pr.ID, "unit_cost_cents": pr.CostCents})
		}
		sale := map[string]any{"client_sale_id": fmt.Sprintf("sample-%d", i), "currency": "KES", "method": "cash",
			"amount_cents": total, "prices_include_tax": true, "lines": lines}
		if err := api("POST", "/api/invoicing/pos/sales", sale, nil); err != nil {
			return err
		}
	}
	// Customers who buy on account, and their invoices.
	var hotel, school struct {
		ID string `json:"id"`
	}
	if err := api("POST", "/api/invoicing/customers", map[string]any{"name": "Savannah Hotel", "company": "Savannah Hotel Ltd", "payment_terms_days": 14}, &hotel); err != nil {
		return err
	}
	if err := api("POST", "/api/invoicing/customers", map[string]any{"name": "Hillside School", "payment_terms_days": 30, "credit_limit_cents": 5000000}, &school); err != nil {
		return err
	}
	for _, c := range []struct {
		id    string
		lines []line
	}{{hotel.ID, []line{{"Eggs (tray of 30)", 10}, {"Milk 500ml", 40}}}, {school.ID, []line{{"Unga wa Ugali 2kg", 20}, {"Sugar 1kg", 10}}}} {
		var lines []map[string]any
		for _, l := range c.lines {
			lines = append(lines, map[string]any{"description": l.name, "quantity": l.qty, "unit_price_cents": by[l.name].PriceCents, "product_id": by[l.name].ID})
		}
		var inv struct {
			ID string `json:"id"`
		}
		if err := api("POST", "/api/invoicing/invoices", map[string]any{"customer_id": c.id, "currency": "KES", "lines": lines}, &inv); err != nil {
			return err
		}
		if err := api("PATCH", "/api/invoicing/invoices/"+inv.ID+"/status", map[string]any{"status": "sent"}, nil); err != nil {
			return err
		}
	}
	// Deals in the pipeline, if CRM is on.
	for _, d := range []struct {
		contact, company, stage string
		value                   int64
	}{
		{"Peter Otieno", "Lakeside Restaurant", "qualified", 12000000},
		{"Grace Achieng", "St. Mary's Clinic", "proposition", 4500000},
		{"Samuel Kiprop", "Kiprop Hardware", "new", 2000000},
	} {
		err := api("POST", "/api/crm/opportunities", map[string]any{"contact_name": d.contact, "company": d.company, "stage": d.stage, "value_cents": d.value, "currency": "KES"}, nil)
		if _, off := err.(errOff); off {
			break
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// seedRestaurant: a menu (on the website too) and the floor's tables.
func seedRestaurant(api apiFunc) error {
	for _, t := range []struct {
		name, area string
		seats      int
	}{{"T1", "Inside", 4}, {"T2", "Inside", 4}, {"T3", "Inside", 2}, {"T4", "Terrace", 6}, {"T5", "Terrace", 4}, {"Bar 1", "Bar", 2}} {
		if err := api("POST", "/api/hospitality/tables", map[string]any{"name": t.name, "area": t.area, "seats": t.seats}, nil); err != nil {
			return err
		}
	}
	// The kitchen's stock in Inventory (base units: kg, litre, piece), so
	// recipes take it with every plate: portions left, sold out and
	// restocking show from day one. Two run low on purpose.
	ingredients, costs := map[string]string{}, map[string]int64{}
	for _, in := range []struct {
		name              string
		cost              int64 // per base unit
		onHand, reorderAt float64
	}{
		{"Maize flour (kg)", 9000, 12, 5}, {"Rice (kg)", 16000, 8, 4}, {"Beef (kg)", 70000, 1.2, 2},
		{"Chicken (kg)", 55000, 4, 2}, {"Tilapia (piece)", 35000, 6, 3}, {"Sukuma wiki (bunch)", 3000, 10, 5},
		{"Potatoes (kg)", 8000, 10, 4}, {"Cooking oil (litre)", 33000, 5, 2}, {"Wheat flour (kg)", 10500, 6, 3},
		{"Milk (litre)", 13000, 3, 4}, {"Tea leaves (kg)", 60000, 1, 0.3}, {"Passion fruit (kg)", 20000, 2, 1},
		{"Soda 500ml (bottle)", 4500, 24, 12},
	} {
		var p struct {
			ID string `json:"id"`
		}
		if err := api("POST", "/api/inventory/products", map[string]any{"name": in.name, "category": "Kitchen", "price_cents": 0,
			"cost_cents": in.cost, "on_hand_qty": in.onHand, "reorder_point": in.reorderAt, "sell_online": false}, &p); err != nil {
			return err
		}
		ingredients[in.name], costs[in.name] = p.ID, in.cost
	}
	recipe := func(parts ...any) []map[string]any {
		var out []map[string]any
		for i := 0; i+1 < len(parts); i += 2 {
			name := parts[i].(string)
			out = append(out, map[string]any{"product_id": ingredients[name], "name": name, "quantity": fmt.Sprint(parts[i+1]),
				"unit_cost_cents": costs[name]})
		}
		return out
	}
	for _, m := range []struct {
		name, cat, station, desc string
		price                    int64
		recipe                   []map[string]any
	}{
		{"Chicken stew & ugali", "Mains", "kitchen", "Slow-cooked chicken in tomato and onion, with ugali and greens.", 45000,
			recipe("Chicken (kg)", 0.25, "Maize flour (kg)", 0.2, "Sukuma wiki (bunch)", 0.25, "Cooking oil (litre)", 0.03)},
		{"Beef pilau", "Mains", "kitchen", "Spiced rice with tender beef, served with kachumbari.", 50000,
			recipe("Rice (kg)", 0.2, "Beef (kg)", 0.15, "Cooking oil (litre)", 0.03)},
		{"Whole tilapia & ugali", "Mains", "kitchen", "Fried tilapia with ugali and sukuma wiki.", 80000,
			recipe("Tilapia (piece)", 1, "Maize flour (kg)", 0.2, "Sukuma wiki (bunch)", 0.25, "Cooking oil (litre)", 0.05)},
		{"Sukuma & ugali", "Mains", "kitchen", "Sautéed greens with ugali.", 30000,
			recipe("Sukuma wiki (bunch)", 0.5, "Maize flour (kg)", 0.2, "Cooking oil (litre)", 0.02)},
		{"Chapati", "Sides", "kitchen", "Soft layered chapati.", 5000, recipe("Wheat flour (kg)", 0.08, "Cooking oil (litre)", 0.01)},
		{"Fries", "Sides", "kitchen", "Crispy potato chips.", 25000, recipe("Potatoes (kg)", 0.3, "Cooking oil (litre)", 0.05)},
		{"Tea", "Drinks", "bar", "Kenyan tea with milk.", 5000, recipe("Milk (litre)", 0.15, "Tea leaves (kg)", 0.005)},
		{"Fresh passion juice", "Drinks", "bar", "Pressed today.", 15000, recipe("Passion fruit (kg)", 0.2)},
		{"Soda 500ml", "Drinks", "bar", "", 7000, recipe("Soda 500ml (bottle)", 1)},
	} {
		if err := api("POST", "/api/hospitality/menu", map[string]any{"name": m.name, "category": m.cat, "station": m.station,
			"description": m.desc, "price_cents": m.price, "listed": true, "recipe": m.recipe}, nil); err != nil {
			return err
		}
	}
	return nil
}

// seedLandlord: one building, two units let (their rent bills follow),
// two vacant and listed on the website.
func seedLandlord(api apiFunc) error {
	var prop struct {
		ID string `json:"id"`
	}
	if err := api("POST", "/api/properties/properties", map[string]any{"name": "Sunrise Apartments", "area": "Kilimani"}, &prop); err != nil {
		return err
	}
	today := time.Now().Format("2006-01-02")
	for _, u := range []struct {
		label, tenant string
		beds, baths   int
		rent          int64
	}{
		{"A1", "Jane Wanjiru", 2, 1, 3500000},
		{"A2", "Brian Otieno", 1, 1, 2500000},
		{"B1", "", 2, 2, 3800000},
		{"B2", "", 3, 2, 4500000},
	} {
		var unit struct {
			ID string `json:"id"`
		}
		vacant := u.tenant == ""
		if err := api("POST", "/api/properties/units", map[string]any{"property_id": prop.ID, "label": u.label, "kind": "rent",
			"bedrooms": u.beds, "bathrooms": u.baths, "rent_cents": u.rent, "deposit_cents": u.rent, "listed": vacant,
			"description": fmt.Sprintf("%d-bedroom apartment with parking and borehole water.", u.beds)}, &unit); err != nil {
			return err
		}
		if !vacant {
			if err := api("POST", "/api/properties/units/"+unit.ID+"/let", map[string]any{"tenant_name": u.tenant, "start_on": today, "due_day": 5}, nil); err != nil {
				return err
			}
		}
	}
	return nil
}
