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

// ShopSeeder is the old public demo's shop (deploy/demo/seed.py), through
// the kernel at base (itself), as the caller. Every sale is cash: never
// M-Pesa, cards or eTIMS. Customers have no email or phone, so nothing
// reaches a real person.
func ShopSeeder(base string) Seeder {
	return func(ctx context.Context, authorization string) error {
		api := func(method, path string, body, out any) error {
			return call(ctx, base, authorization, method, path, body, out)
		}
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
}
