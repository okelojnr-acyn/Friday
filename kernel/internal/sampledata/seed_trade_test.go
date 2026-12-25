package sampledata

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// Each trade gets its own samples (owner 2026-12-25: a fashion shop showed
// a supermarket's groceries): checked against a fake Friday API.
func TestSamplesFollowTheTrade(t *testing.T) {
	type call struct{ method, path, body string }
	run := func(trade string) []call {
		var mu sync.Mutex
		var calls []call
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			mu.Lock()
			calls = append(calls, call{r.Method, r.URL.Path, string(b)})
			mu.Unlock()
			if r.URL.Path == "/api/inventory/products/bulk" {
				var in struct {
					Products []struct {
						Name       string `json:"name"`
						PriceCents int64  `json:"price_cents"`
					} `json:"products"`
				}
				json.Unmarshal(b, &in)
				out := []product{}
				for i, p := range in.Products {
					out = append(out, product{ID: strings.Repeat("a", i+1), Name: p.Name, PriceCents: p.PriceCents})
				}
				json.NewEncoder(w).Encode(out)
				return
			}
			w.Write([]byte(`{"id":"x1"}`))
		}))
		defer srv.Close()
		if err := TradeSeeder(srv.URL)(context.Background(), trade, "Bearer t"); err != nil {
			t.Fatalf("%s: %v", trade, err)
		}
		return calls
	}
	bulk := func(calls []call) string {
		for _, c := range calls {
			if c.path == "/api/inventory/products/bulk" {
				return c.body
			}
		}
		return ""
	}
	if b := bulk(run("fashion")); !strings.Contains(b, "Wrap dress") || strings.Contains(b, "Unga") {
		t.Fatalf("fashion samples: %s", b)
	}
	if b := bulk(run("pharmacy")); !strings.Contains(b, "Paracetamol") || strings.Contains(b, "Unga") {
		t.Fatalf("pharmacy samples: %s", b)
	}
	if b := bulk(run("liquor")); !strings.Contains(b, "Whisky") {
		t.Fatalf("liquor samples: %s", b)
	}
	if b := bulk(run("supermarket")); !strings.Contains(b, "Unga wa Ugali") {
		t.Fatalf("supermarket samples: %s", b)
	}
	hire := run("hire")
	machines := 0
	for _, c := range hire {
		if c.method == "POST" && c.path == "/api/fleets/vehicles" {
			machines++
		}
	}
	if b := bulk(hire); machines != 4 || !strings.Contains(b, `"Jet ski 30 min"`) || !strings.Contains(b, `"kind":"service"`) {
		t.Fatalf("hire: %d machines, %s", machines, b)
	}
}
