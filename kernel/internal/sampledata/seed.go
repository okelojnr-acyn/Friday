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
		case "rentals", "property", "real estate":
			return seedLandlord(api)
		case "hire", "boat hire", "water sports":
			return seedHire(api)
		}
		return seedCatalog(api, catalogFor(trade))
	}
}

type apiFunc func(method, path string, body, out any) error

// item is a sample product (prices include VAT, the Kenyan default the
// preset sets); a service has no stock.
type item struct {
	name, cat   string
	price, cost int64
	qty         int
	service     bool
}

type line struct {
	name string
	qty  int64
}

// catalog is a trade's sample shop: what it sells, cash sales at the till,
// and two customers who buy on account.
type catalog struct {
	items     []item
	sales     [][]line
	accounts  [2]string
	onAccount [2][]line
}

// catalogFor is the sample shop for a trade (owner 2026-12-25: a fashion
// shop or a pharmacy must not get groceries); groceries for the rest.
func catalogFor(trade string) catalog {
	switch trade {
	case "fashion":
		return catalog{items: []item{
			{"Linen shirt", "Men", 250000, 140000, 20, false},
			{"Chino trousers", "Men", 320000, 180000, 18, false},
			{"Wrap dress", "Women", 380000, 210000, 15, false},
			{"Kitenge skirt", "Women", 220000, 120000, 25, false},
			{"Denim jacket", "Unisex", 450000, 260000, 10, false},
			{"Leather sandals", "Shoes", 280000, 150000, 16, false},
			{"Canvas sneakers", "Shoes", 350000, 200000, 14, false},
			{"Leather handbag", "Bags", 520000, 300000, 8, false},
			{"Kikoy scarf", "Accessories", 90000, 45000, 30, false},
			{"Alterations", "Services", 50000, 0, 0, true},
		}, sales: [][]line{
			{{"Linen shirt", 1}, {"Chino trousers", 1}},
			{{"Wrap dress", 1}},
			{{"Kitenge skirt", 2}, {"Kikoy scarf", 1}},
			{{"Canvas sneakers", 1}},
			{{"Leather handbag", 1}, {"Alterations", 1}},
		}, accounts: [2]string{"Savannah Hotel", "Hillside School"},
			onAccount: [2][]line{{{"Linen shirt", 6}}, {{"Kitenge skirt", 10}}}}
	case "liquor":
		return catalog{items: []item{
			{"Red wine 750ml", "Wine", 120000, 80000, 24, false},
			{"White wine 750ml", "Wine", 110000, 72000, 24, false},
			{"Whisky 750ml", "Spirits", 280000, 200000, 12, false},
			{"Vodka 750ml", "Spirits", 150000, 100000, 18, false},
			{"Gin 750ml", "Spirits", 180000, 120000, 15, false},
			{"Lager 500ml", "Beer", 25000, 17000, 120, false},
			{"Cider 330ml", "Beer", 30000, 20000, 48, false},
			{"Tonic water 300ml", "Mixers", 8000, 5000, 60, false},
			{"Ice 2kg", "Mixers", 15000, 8000, 30, false},
		}, sales: [][]line{
			{{"Lager 500ml", 6}},
			{{"Red wine 750ml", 1}, {"Ice 2kg", 1}},
			{{"Gin 750ml", 1}, {"Tonic water 300ml", 4}},
			{{"Whisky 750ml", 1}},
			{{"Cider 330ml", 4}, {"Lager 500ml", 2}},
		}, accounts: [2]string{"Savannah Hotel", "Lakeside Lounge"},
			onAccount: [2][]line{{{"Red wine 750ml", 12}, {"White wine 750ml", 12}}, {{"Lager 500ml", 48}}}}
	case "pharmacy":
		return catalog{items: []item{
			{"Paracetamol 500mg (20)", "Pain relief", 15000, 8000, 80, false},
			{"Ibuprofen 400mg (20)", "Pain relief", 25000, 14000, 60, false},
			{"Cough syrup 100ml", "Cold and flu", 38000, 22000, 30, false},
			{"Vitamin C (30)", "Vitamins", 45000, 26000, 40, false},
			{"Oral rehydration salts (10)", "First aid", 20000, 11000, 50, false},
			{"Plasters (20)", "First aid", 18000, 9000, 40, false},
			{"Hand sanitiser 250ml", "Hygiene", 30000, 17000, 35, false},
			{"Dairy meal 70kg", "Animal feeds", 340000, 290000, 10, false},
			{"Dog dewormer (4)", "Animal health", 60000, 35000, 20, false},
			{"Blood pressure check", "Services", 20000, 0, 0, true},
		}, sales: [][]line{
			{{"Paracetamol 500mg (20)", 1}, {"Cough syrup 100ml", 1}},
			{{"Vitamin C (30)", 2}},
			{{"Oral rehydration salts (10)", 1}, {"Plasters (20)", 1}},
			{{"Blood pressure check", 1}},
			{{"Dog dewormer (4)", 1}, {"Dairy meal 70kg", 1}},
		}, accounts: [2]string{"St. Mary's Clinic", "Hillside School"},
			onAccount: [2][]line{{{"Ibuprofen 400mg (20)", 20}}, {{"Plasters (20)", 10}, {"Hand sanitiser 250ml", 10}}}}
	case "services", "ngo":
		return catalog{items: []item{
			{"Consultation (1 hour)", "Services", 250000, 0, 0, true},
			{"Standard service", "Services", 500000, 0, 0, true},
			{"Call-out fee", "Services", 100000, 0, 0, true},
			{"Monthly support", "Services", 1500000, 0, 0, true},
		}, sales: [][]line{
			{{"Consultation (1 hour)", 1}},
			{{"Standard service", 1}, {"Call-out fee", 1}},
			{{"Consultation (1 hour)", 2}},
		}, accounts: [2]string{"Savannah Hotel", "Hillside School"},
			onAccount: [2][]line{{{"Monthly support", 1}}, {{"Standard service", 2}}}}
	}
	return catalog{items: []item{
		{"Unga wa Ugali 2kg", "Flour & grains", 21000, 17500, 60, false},
		{"Rice Pishori 1kg", "Flour & grains", 22000, 18000, 45, false},
		{"Sugar 1kg", "Flour & grains", 18500, 15500, 50, false},
		{"Cooking Oil 1L", "Cooking", 32000, 26500, 30, false},
		{"Milk 500ml", "Dairy", 6500, 5200, 80, false},
		{"Yoghurt 500ml", "Dairy", 13000, 10000, 24, false},
		{"Bread 400g", "Bakery", 6500, 5200, 40, false},
		{"Eggs (tray of 30)", "Fresh", 48000, 42000, 12, false},
		{"Tomatoes 1kg", "Fresh", 12000, 8000, 25, false},
		{"Bar Soap 800g", "Household", 25000, 20000, 30, false},
		{"Tissue (10 rolls)", "Household", 52000, 44000, 15, false},
		{"Soda 500ml", "Drinks", 7000, 5000, 96, false},
	}, sales: [][]line{
		{{"Unga wa Ugali 2kg", 2}, {"Sugar 1kg", 1}, {"Milk 500ml", 4}},
		{{"Bread 400g", 2}, {"Milk 500ml", 2}},
		{{"Cooking Oil 1L", 1}, {"Rice Pishori 1kg", 2}, {"Tomatoes 1kg", 1}},
		{{"Soda 500ml", 6}},
		{{"Eggs (tray of 30)", 1}, {"Bread 400g", 1}},
		{{"Bar Soap 800g", 2}, {"Tissue (10 rolls)", 1}},
		{{"Yoghurt 500ml", 3}, {"Soda 500ml", 2}},
	}, accounts: [2]string{"Savannah Hotel", "Hillside School"},
		onAccount: [2][]line{{{"Eggs (tray of 30)", 10}, {"Milk 500ml", 40}}, {{"Unga wa Ugali 2kg", 20}, {"Sugar 1kg", 10}}}}
}

// seedCatalog fills a shop: the products (on the website too), a till, cash
// sales, two customers on account with sent invoices, and CRM deals.
func seedCatalog(api apiFunc, c catalog) error {
	var bulk []map[string]any
	for _, x := range c.items {
		p := map[string]any{"name": x.name, "category": x.cat, "price_cents": x.price, "cost_cents": x.cost}
		if x.service {
			p["kind"] = "service"
		} else {
			p["on_hand_qty"], p["reorder_point"] = x.qty, max(5, x.qty/5)
		}
		bulk = append(bulk, p)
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
	for i, ls := range c.sales {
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
	for i, name := range c.accounts {
		var cust struct {
			ID string `json:"id"`
		}
		if err := api("POST", "/api/invoicing/customers", map[string]any{"name": name, "payment_terms_days": 14 + 16*i}, &cust); err != nil {
			return err
		}
		var lines []map[string]any
		for _, l := range c.onAccount[i] {
			lines = append(lines, map[string]any{"description": l.name, "quantity": l.qty, "unit_price_cents": by[l.name].PriceCents, "product_id": by[l.name].ID})
		}
		var inv struct {
			ID string `json:"id"`
		}
		if err := api("POST", "/api/invoicing/invoices", map[string]any{"customer_id": cust.ID, "currency": "KES", "lines": lines}, &inv); err != nil {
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

// seedHire: machines in Fleets (what the website's hire section counts and
// books) and the packages sold as Inventory services, with till sales.
func seedHire(api apiFunc) error {
	for _, v := range []struct{ name, kind string }{
		{"Jet ski 1", "jetski"}, {"Jet ski 2", "jetski"}, {"Jet ski 3", "jetski"}, {"Speedboat", "boat"},
	} {
		if err := api("POST", "/api/fleets/vehicles", map[string]any{"name": v.name, "kind": v.kind, "fuel_type": "gasoline", "status": "active"}, nil); err != nil {
			return err
		}
	}
	return seedCatalog(api, catalog{items: []item{
		{"Jet ski 30 min", "Jet ski", 400000, 0, 0, true},
		{"Jet ski 1 hour", "Jet ski", 700000, 0, 0, true},
		{"Boat trip 2 hours", "Boat", 1200000, 0, 0, true},
		{"Snorkel set hire", "Extras", 50000, 0, 0, true},
		{"Life jacket", "Shop", 350000, 220000, 10, false},
	}, sales: [][]line{
		{{"Jet ski 30 min", 2}},
		{{"Boat trip 2 hours", 1}, {"Snorkel set hire", 4}},
		{{"Jet ski 1 hour", 1}},
	}, accounts: [2]string{"Savannah Hotel", "Coral Beach Resort"},
		onAccount: [2][]line{{{"Boat trip 2 hours", 3}}, {{"Jet ski 30 min", 6}}}})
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
