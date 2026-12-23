package gateway

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/acyn-innovation/friday/kernel/internal/registry"
)

// Pinger is the one method of the kernel's DB pool HealthHandler needs
// (pgxpool.Pool satisfies it); an interface so tests need no database.
type Pinger interface {
	Ping(ctx context.Context) error
}

type componentHealth struct {
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

type healthReport struct {
	Status string                     `json:"status"`
	Kernel componentHealth            `json:"kernel"`
	Apps   map[string]componentHealth `json:"apps"`
	// Events not yet accepted by their subscriber; stuck = older than 10
	// minutes (informational: a down app already shows in Apps).
	Events *eventHealth `json:"events,omitempty"`
	// Deliveries whose next try is due now; a growing oldest_due_seconds
	// means the delivery loop is behind (FCL alerts on it).
	Deliveries *deliveryHealth `json:"deliveries,omitempty"`
	// Etims: Invoicing's totals for automatic eTIMS sending (counts only),
	// passed through for Friday Cloud Labs support's monitor.
	Etims json.RawMessage `json:"etims,omitempty"`
}

type deliveryHealth struct {
	Due              int `json:"due"`
	OldestDueSeconds int `json:"oldest_due_seconds"`
}

// DeliveryLagFunc reports due deliveries and the oldest one's wait in seconds.
type DeliveryLagFunc func(ctx context.Context) (due, oldestDueSeconds int, err error)

var healthDeliveryLag DeliveryLagFunc

// WithDeliveryLag adds the delivery lag to the health report.
func WithDeliveryLag(f DeliveryLagFunc) { healthDeliveryLag = f }

type eventHealth struct {
	Pending int `json:"pending"`
	Stuck   int `json:"stuck"`
}

// EventCountsFunc reports pending and stuck event deliveries.
type EventCountsFunc func(ctx context.Context) (pending, stuck int, err error)

// WithEventCounts adds event delivery counts to the health report.
var healthEventCounts EventCountsFunc

func WithEventCounts(f EventCountsFunc) { healthEventCounts = f }

// HealthHandler is the install-wide readiness check: the kernel's own
// DB plus every app's GET /health (which itself runs a real query, see
// friday_common.create_app), checked in parallel. 200 only if all are
// ok, else 503 with per-component detail -- the single URL a post-update
// smoke check needs. Unauthenticated on purpose (deploy tooling has no
// session); it exposes only app names and error *classes*, never error
// text that could carry connection details.
//
// Exists because on 2026-11-10 every app's DB access was broken in
// production for days while every liveness check said "ok".
func HealthHandler(apps []registry.App, db Pinger, client *http.Client) http.Handler {
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
		defer cancel()

		report := healthReport{Status: "ok", Kernel: componentHealth{Status: "ok"}, Apps: map[string]componentHealth{}}
		if err := db.Ping(ctx); err != nil {
			report.Kernel = componentHealth{Status: "error", Error: "db unreachable"}
		}

		var mu sync.Mutex
		var wg sync.WaitGroup
		for _, app := range apps {
			wg.Add(1)
			go func(app registry.App) {
				defer wg.Done()
				h, etims := checkApp(ctx, client, app)
				mu.Lock()
				report.Apps[app.Name] = h
				if len(etims) > 0 {
					report.Etims = etims
				}
				mu.Unlock()
			}(app)
		}
		wg.Wait()
		if healthEventCounts != nil {
			if p, s, err := healthEventCounts(ctx); err == nil {
				report.Events = &eventHealth{Pending: p, Stuck: s}
			}
		}
		if healthDeliveryLag != nil {
			if d, o, err := healthDeliveryLag(ctx); err == nil {
				report.Deliveries = &deliveryHealth{Due: d, OldestDueSeconds: o}
			}
		}

		healthy := report.Kernel.Status == "ok"
		for _, h := range report.Apps {
			if h.Status != "ok" {
				healthy = false
			}
		}
		status := http.StatusOK
		if !healthy {
			report.Status = "error"
			status = http.StatusServiceUnavailable
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(report)
	})
}

// checkApp also returns the app's "etims" figures, when it reports any.
func checkApp(ctx context.Context, client *http.Client, app registry.App) (componentHealth, json.RawMessage) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(app.BaseURL, "/")+"/health", nil)
	if err != nil {
		return componentHealth{Status: "error", Error: "bad app URL"}, nil
	}
	resp, err := client.Do(req)
	if err != nil {
		return componentHealth{Status: "error", Error: "unreachable"}, nil
	}
	defer resp.Body.Close()
	var body struct {
		Status string          `json:"status"`
		Error  string          `json:"error"`
		Etims  json.RawMessage `json:"etims"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&body)
	if resp.StatusCode == http.StatusOK && body.Status == "ok" {
		return componentHealth{Status: "ok"}, body.Etims
	}
	if body.Error != "" {
		return componentHealth{Status: "error", Error: body.Error}, nil
	}
	return componentHealth{Status: "error", Error: http.StatusText(resp.StatusCode)}, nil
}
