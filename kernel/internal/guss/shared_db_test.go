package guss

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
	"github.com/acyn-innovation/friday/kernel/internal/db"
)

// Shared Guss: its key works only for businesses that turned it on, a
// link made in one business can't land in another, and Friday's pushes to
// it name the business.
func TestSharedGuss(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set on CI")
		}
		t.Skip("KERNEL_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool, "../../migrations"); err != nil {
		t.Fatal(err)
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	newOrg := func() (org, owner string) {
		must(pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug) VALUES ('Shop', 'shop-' || gen_random_uuid()) RETURNING id::text`).Scan(&org))
		must(pool.QueryRow(ctx, `INSERT INTO core.users (email) VALUES ('o-' || gen_random_uuid() || '@x.test') RETURNING id::text`).Scan(&owner))
		_, err := pool.Exec(ctx, `INSERT INTO core.memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`, org, owner)
		must(err)
		_, err = pool.Exec(ctx, `INSERT INTO core.apps (name, label) VALUES ('inventory', 'Inventory'), ('crm', 'CRM') ON CONFLICT DO NOTHING`)
		must(err)
		_, err = pool.Exec(ctx, `INSERT INTO core.app_installs (org_id, app_name) VALUES ($1, 'inventory'), ($1, 'crm')`, org)
		must(err)
		return
	}
	on, onOwner := newOrg()
	off, offOwner := newOrg()

	var mu sync.Mutex
	var pushed []string // the org header of each push to the shared Guss
	gussSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		pushed = append(pushed, r.Header.Get(OrgHeader)+" "+r.URL.Path)
		io.WriteString(w, `{}`)
	}))
	defer gussSrv.Close()
	secret := strings.Repeat("s", 40)
	h := &Handlers{Pool: pool, Client: gussSrv.Client(),
		Shared: &Shared{keyHash: sha(secret), Bot: "FridayGussBot", URL: gussSrv.URL, Token: strings.Repeat("t", 30)}}
	as := func(org, user string, r *http.Request) *http.Request {
		return r.WithContext(auth.WithClaims(r.Context(), &auth.Claims{OrgID: org, Role: "owner", RegisteredClaims: jwt.RegisteredClaims{Subject: user}}))
	}
	svc := func(hf http.HandlerFunc, path, org, body string) (int, string) {
		r := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(body))
		r.Header.Set("Authorization", "Bearer "+sharedKeyPrefix+secret)
		if org != "" {
			r.Header.Set(OrgHeader, org)
		}
		w := httptest.NewRecorder()
		hf(w, r)
		return w.Code, w.Body.String()
	}

	// The owner turns it on; Guss may record stock, read the rest.
	w := httptest.NewRecorder()
	h.SetShared(w, as(on, onOwner, httptest.NewRequest(http.MethodPost, "/guss/shared", nil)))
	if w.Code != 200 {
		t.Fatalf("turn on: %d %s", w.Code, w.Body.String())
	}
	acc, _, err := h.loadAccess(ctx, on)
	must(err)
	if acc["inventory"] != "write" || acc["crm"] != "read" {
		t.Fatalf("default access %v", acc)
	}

	// The key acts for that business only.
	if c, _ := svc(h.LinkCode, "/guss/svc/link-code", on, `{"telegram_id": 5}`); c != 200 {
		t.Fatalf("shared org refused: %d", c)
	}
	if c, _ := svc(h.LinkCode, "/guss/svc/link-code", off, `{"telegram_id": 5}`); c != http.StatusUnauthorized {
		t.Fatalf("an org without shared Guss: %d", c)
	}
	bad := httptest.NewRequest(http.MethodPost, "/guss/svc/link-code", bytes.NewBufferString(`{"telegram_id": 5}`))
	bad.Header.Set("Authorization", "Bearer "+sharedKeyPrefix+strings.Repeat("x", 40))
	bad.Header.Set(OrgHeader, on)
	if _, ok := h.service(bad); ok {
		t.Fatal("a wrong shared key passed")
	}

	// Link my Telegram points at the shared bot; Guss redeems the code
	// without knowing the business and learns it.
	link := func(org, user string) string {
		w := httptest.NewRecorder()
		h.WebLinkCode(w, as(org, user, httptest.NewRequest(http.MethodPost, "/guss/link-code", nil)))
		var out struct{ Link string }
		json.Unmarshal(w.Body.Bytes(), &out)
		return out.Link
	}
	l := link(on, onOwner)
	if !strings.HasPrefix(l, "https://t.me/FridayGussBot?start=link-") {
		t.Fatalf("link %q", l)
	}
	code := strings.TrimPrefix(l, "https://t.me/FridayGussBot?start=link-")
	if c, body := svc(h.Redeem, "/guss/svc/redeem", "", `{"code": "`+code+`", "telegram_id": 77, "name": "Amina"}`); c != 200 || !strings.Contains(body, `"org_id":"`+on+`"`) {
		t.Fatalf("redeem: %d %s", c, body)
	}
	if c, body := svc(h.Whois, "/guss/svc/shared/whois", "", `{"telegram_id": 77}`); c != 200 || !strings.Contains(body, on) || !strings.Contains(body, `"currency":"KES","name":"Shop"`) {
		t.Fatalf("whois: %d %s", c, body)
	}
	if c, _ := svc(h.Whois, "/guss/svc/shared/whois", "", `{"telegram_id": 78}`); c != http.StatusNotFound {
		t.Fatalf("whois unlinked: %d", c)
	}

	// One person in two shared businesses (owner 2026-12-25): the newest link
	// first, both listed; /switch picks the other; a business they aren't
	// linked to (or one without shared Guss) can't be picked.
	two, twoOwner := newOrg()
	w2 := httptest.NewRecorder()
	h.SetShared(w2, as(two, twoOwner, httptest.NewRequest(http.MethodPost, "/guss/shared", nil)))
	// A Telegram id of its own, so links left by earlier runs don't count.
	tg := fmt.Sprint(time.Now().UnixNano()%1_000_000_000 + 1000)
	for _, b := range [][2]string{{on, onOwner}, {two, twoOwner}} {
		code := strings.TrimPrefix(link(b[0], b[1]), "https://t.me/FridayGussBot?start=link-")
		if c, body := svc(h.Redeem, "/guss/svc/redeem", "", `{"code": "`+code+`", "telegram_id": `+tg+`, "name": "Amina"}`); c != 200 {
			t.Fatalf("redeem: %d %s", c, body)
		}
	}
	if c, body := svc(h.Whois, "/guss/svc/shared/whois", "", `{"telegram_id": `+tg+`}`); c != 200 || !strings.HasPrefix(body, `{"businesses":[{"org_id":"`+two+`"`) || !strings.Contains(body, `"org_id":"`+on+`"`) || !strings.Contains(body, `"org_id":"`+two+`","time_zone"`) {
		t.Fatalf("whois in two: %d %s", c, body)
	}
	if c, body := svc(h.Whois, "/guss/svc/shared/whois", "", `{"telegram_id": `+tg+`, "choose": "`+on+`"}`); c != 200 || !strings.HasSuffix(strings.TrimSpace(body), `"org_id":"`+on+`","time_zone":"`+mustTZ(body)+`"}`) {
		t.Fatalf("switch: %d %s", c, body)
	}
	if c, body := svc(h.Whois, "/guss/svc/shared/whois", "", `{"telegram_id": `+tg+`}`); c != 200 || !strings.Contains(body, `"name":"Shop","org_id":"`+on+`"`) {
		t.Fatalf("the choice stays: %d %s", c, body)
	}
	// Paused (unpaid in Friday Host): Guss is told, and stays quiet for it.
	pool.Exec(ctx, `UPDATE core.orgs SET suspended_at = now() WHERE id::text = $1`, on)
	if c, body := svc(h.Whois, "/guss/svc/shared/whois", "", `{"telegram_id": `+tg+`}`); c != http.StatusPaymentRequired || !strings.Contains(body, `"code":"suspended"`) {
		t.Fatalf("paused business: %d %s", c, body)
	}
	pool.Exec(ctx, `UPDATE core.orgs SET suspended_at = NULL WHERE id::text = $1`, on)
	if c, _ := svc(h.Whois, "/guss/svc/shared/whois", "", `{"telegram_id": `+tg+`, "choose": "`+off+`"}`); c != http.StatusNotFound {
		t.Fatalf("picking a business without shared Guss: %d", c)
	}

	// A code from a business without shared Guss can't be redeemed by it.
	other := "other-" + off
	_, err = pool.Exec(ctx, `INSERT INTO core.guss_web_codes (code_hash, org_id, user_id, expires_at) VALUES ($1, $2, $3, now() + interval '5 minutes')`,
		sha("web:"+other), off, offOwner)
	must(err)
	if c, _ := svc(h.Redeem, "/guss/svc/redeem", "", `{"code": "`+other+`", "telegram_id": 79}`); c != http.StatusNotFound {
		t.Fatalf("redeemed another business's code: %d", c)
	}

	// Pushes reach the shared Guss naming the business; Status says connected.
	// (SetShared's own pushes may land too, the second business's among them:
	// they run in the background.)
	h.AccessChanged(on)
	mu.Lock()
	for _, p := range pushed {
		if p != on+" /api/access-changed" && p != two+" /api/access-changed" {
			t.Fatalf("pushes %v", pushed)
		}
	}
	if len(pushed) == 0 {
		t.Fatal("no push reached the shared Guss")
	}
	mu.Unlock()
	w = httptest.NewRecorder()
	h.Status(w, as(on, onOwner, httptest.NewRequest(http.MethodGet, "/guss/status", nil)))
	if !strings.Contains(w.Body.String(), `"connected":true`) || !strings.Contains(w.Body.String(), `"linked":true`) {
		t.Fatalf("status %s", w.Body.String())
	}
}

// mustTZ is the time zone at the end of a whois answer.
func mustTZ(body string) string {
	i := strings.LastIndex(body, `"time_zone":"`)
	if i < 0 {
		return ""
	}
	rest := body[i+len(`"time_zone":"`):]
	return rest[:strings.Index(rest, `"`)]
}
