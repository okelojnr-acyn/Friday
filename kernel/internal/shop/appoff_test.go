package shop

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
)

// A website can't reach an app its business turned off (a hotel site's
// rooms with Hospitality off): 404, and the app is never asked.
func TestWebsiteSkipsAnAppThatIsOff(t *testing.T) {
	asked := 0
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked++
		w.Write([]byte(`[]`))
	}))
	defer app.Close()
	h := &Handlers{
		Issuer:         auth.NewIssuer(strings.Repeat("s", 32), time.Hour),
		HospitalityURL: app.URL,
		InventoryURL:   app.URL + "/inv",
		Reaches:        func(_ context.Context, _, name string) bool { return name != "hospitality" },
	}
	k := keyInfo{id: "k", orgID: "o"}
	resp, err := h.app(context.Background(), k, h.HospitalityURL, "/shop/rooms")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusNotFound || asked != 0 || !strings.Contains(string(body), "doesn't offer") {
		t.Fatalf("off: %d %s (asked %d)", resp.StatusCode, body, asked)
	}
	resp, err = h.app(context.Background(), k, h.InventoryURL, "/shop/catalog")
	if err != nil || resp.StatusCode != http.StatusOK || asked != 1 {
		t.Fatalf("on: %v %v (asked %d)", err, resp, asked)
	}
}
