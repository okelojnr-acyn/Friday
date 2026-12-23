package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/acyn-innovation/friday/kernel/internal/registry"
)

type fakePinger struct{ err error }

func (f fakePinger) Ping(context.Context) error { return f.err }

func appServer(status int, body string) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
}

func runHealth(t *testing.T, apps []registry.App, db Pinger) (int, healthReport) {
	t.Helper()
	rec := httptest.NewRecorder()
	HealthHandler(apps, db, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/health", nil))
	var rep healthReport
	if err := json.Unmarshal(rec.Body.Bytes(), &rep); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	return rec.Code, rep
}

func TestHealthAllOK(t *testing.T) {
	a := appServer(200, `{"status":"ok","db":"ok"}`)
	defer a.Close()
	code, rep := runHealth(t, []registry.App{{Name: "crm", BaseURL: a.URL}}, fakePinger{})
	if code != 200 || rep.Status != "ok" || rep.Apps["crm"].Status != "ok" {
		t.Fatalf("got %d %+v", code, rep)
	}
}

// The 2026-11-10 failure shape: process up, DB broken.
func TestHealthReportsAppDBFailure(t *testing.T) {
	ok := appServer(200, `{"status":"ok"}`)
	defer ok.Close()
	broken := appServer(503, `{"status":"error","error":"TypeError"}`)
	defer broken.Close()
	code, rep := runHealth(t, []registry.App{
		{Name: "crm", BaseURL: broken.URL},
		{Name: "fleets", BaseURL: ok.URL},
	}, fakePinger{})
	if code != http.StatusServiceUnavailable || rep.Status != "error" {
		t.Fatalf("want 503/error, got %d %+v", code, rep)
	}
	if rep.Apps["crm"].Error != "TypeError" || rep.Apps["fleets"].Status != "ok" {
		t.Fatalf("per-app detail wrong: %+v", rep.Apps)
	}
}

func TestHealthReportsUnreachableAppAndKernelDB(t *testing.T) {
	code, rep := runHealth(t, []registry.App{{Name: "crm", BaseURL: "http://127.0.0.1:1"}}, fakePinger{err: errors.New("down")})
	if code != http.StatusServiceUnavailable || rep.Kernel.Status != "error" || rep.Apps["crm"].Error != "unreachable" {
		t.Fatalf("got %d %+v", code, rep)
	}
}

func TestHealthReportsDeliveryLag(t *testing.T) {
	t.Cleanup(func() { WithDeliveryLag(nil) })
	_, rep := runHealth(t, nil, fakePinger{})
	if rep.Deliveries != nil {
		t.Fatalf("no lag func: want no field, got %+v", rep.Deliveries)
	}
	WithDeliveryLag(func(context.Context) (int, int, error) { return 3, 720, nil })
	_, rep = runHealth(t, nil, fakePinger{})
	if rep.Deliveries == nil || rep.Deliveries.Due != 3 || rep.Deliveries.OldestDueSeconds != 720 {
		t.Fatalf("got %+v", rep.Deliveries)
	}
}

// Invoicing's eTIMS sending totals reach the kernel's /health for Friday
// Cloud Labs support's monitor; an app without them adds nothing.
func TestHealthPassesOnEtimsTotals(t *testing.T) {
	inv := appServer(200, `{"status":"ok","db":"ok","etims":{"businesses":3,"waiting":2,"oldest_waiting_seconds":7300,"failing":1,"needs_person":1}}`)
	defer inv.Close()
	crm := appServer(200, `{"status":"ok","db":"ok"}`)
	defer crm.Close()
	code, rep := runHealth(t, []registry.App{{Name: "invoicing", BaseURL: inv.URL}, {Name: "crm", BaseURL: crm.URL}}, fakePinger{})
	var e struct {
		Businesses  int `json:"businesses"`
		Oldest      int `json:"oldest_waiting_seconds"`
		NeedsPerson int `json:"needs_person"`
	}
	if code != 200 || json.Unmarshal(rep.Etims, &e) != nil || e.Businesses != 3 || e.Oldest != 7300 || e.NeedsPerson != 1 {
		t.Fatalf("got %d %s", code, rep.Etims)
	}
	// A broken invoicing reports its failure, not stale figures.
	bad := appServer(503, `{"status":"error","error":"OperationalError","etims":{"businesses":9}}`)
	defer bad.Close()
	_, rep = runHealth(t, []registry.App{{Name: "invoicing", BaseURL: bad.URL}}, fakePinger{})
	if len(rep.Etims) != 0 {
		t.Fatalf("figures from a failing app: %s", rep.Etims)
	}
	_, rep = runHealth(t, []registry.App{{Name: "crm", BaseURL: crm.URL}}, fakePinger{})
	if len(rep.Etims) != 0 {
		t.Fatalf("etims without an app reporting it: %s", rep.Etims)
	}
}
