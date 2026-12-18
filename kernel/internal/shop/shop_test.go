package shop

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
	"github.com/acyn-innovation/friday/kernel/internal/db"
)

func TestShopKeysAndPublicCatalog(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set in CI")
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
	var orgID string
	if err := pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, currency) VALUES ('Duka', $1, 'KES') RETURNING id::text`,
		fmt.Sprintf("duka-%d", time.Now().UnixNano())).Scan(&orgID); err != nil {
		t.Fatal(err)
	}
	issuer := auth.NewIssuer(strings.Repeat("s", 32), time.Hour)
	var seen *auth.Claims
	inventory := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen, _ = issuer.Verify(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		if r.URL.Path == "/shop/catalog" {
			w.Write([]byte(`[{"id":"p1","name":"Tea","price_cents":35000,"in_stock":true}]`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer inventory.Close()
	h := &Handlers{Pool: pool, Issuer: issuer, InventoryURL: inventory.URL}

	as := func(role string, hf http.HandlerFunc, method, path string, body any) *httptest.ResponseRecorder {
		var b bytes.Buffer
		json.NewEncoder(&b).Encode(body)
		r := httptest.NewRequest(method, path, &b)
		r = r.WithContext(auth.WithClaims(r.Context(), &auth.Claims{OrgID: orgID, Role: role}))
		w := httptest.NewRecorder()
		hf(w, r)
		return w
	}
	if w := as("member", h.Create, "POST", "/orgs/shop-keys", map[string]any{}); w.Code != 403 {
		t.Fatalf("a member made a key: %d", w.Code)
	}
	if w := as("owner", h.Create, "POST", "/orgs/shop-keys", map[string]any{"origins": []string{"ftp://x"}}); w.Code != 400 {
		t.Fatalf("bad site accepted: %d", w.Code)
	}
	w := as("owner", h.Create, "POST", "/orgs/shop-keys", map[string]any{"name": "Web", "origins": []string{"https://duka.example/"}})
	var key KeyView
	json.NewDecoder(w.Body).Decode(&key)
	if w.Code != 201 || !strings.HasPrefix(key.Key, "fpk_") || len(key.Origins) != 1 || key.Origins[0] != "https://duka.example" {
		t.Fatalf("create: %d %+v", w.Code, key)
	}

	get := func(path, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		w.Header().Set("Access-Control-Allow-Origin", "https://friday.example") // the kernel's own CORS ran first
		h.Catalog(w, r)
		return w
	}
	if w := get("/public/catalog", ""); w.Code != 401 || w.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("no key: %d", w.Code)
	}
	w = get("/public/catalog?key="+key.Key, "https://duka.example")
	if w.Code != 200 || w.Header().Get("Access-Control-Allow-Origin") != "https://duka.example" ||
		!strings.Contains(w.Body.String(), `"currency":"KES"`) || !strings.Contains(w.Body.String(), `"name":"Tea"`) {
		t.Fatalf("catalog: %d %q %s", w.Code, w.Header().Get("Access-Control-Allow-Origin"), w.Body)
	}
	if seen == nil || seen.Via != Via || seen.Role != "shop" || seen.OrgID != orgID || seen.ExpiresAt.Sub(time.Now()) > 2*time.Minute {
		t.Fatalf("Inventory got %+v", seen)
	}
	// Refused, but readable there (an error holds no shop data).
	if w := get("/public/catalog?key="+key.Key, "https://elsewhere.example"); w.Code != 403 || w.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("another site: %d %q", w.Code, w.Header().Get("Access-Control-Allow-Origin"))
	}

	// The look: stored fields win, the rest are defaults; a key, no staff token.
	pool.Exec(ctx, `UPDATE core.orgs SET storefront = '{"store_name":"Duka"}' WHERE id::text = $1`, orgID)
	look := func(path, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		h.Storefront(w, r)
		return w
	}
	if w := look("/public/storefront", ""); w.Code != 401 {
		t.Fatalf("storefront without a key: %d", w.Code)
	}
	if w := look("/public/storefront?key=fpk_nope", ""); w.Code != 401 {
		t.Fatalf("storefront with a bad key: %d", w.Code)
	}
	if w := look("/public/storefront?key="+key.Key, "https://elsewhere.example"); w.Code != 403 {
		t.Fatalf("storefront for another site: %d", w.Code)
	}
	w = look("/public/storefront?key="+key.Key, "https://duka.example")
	var sf map[string]any
	json.NewDecoder(w.Body).Decode(&sf)
	if w.Code != 200 || w.Header().Get("Cache-Control") != "public, max-age=60" || len(sf) != 10 ||
		sf["store_name"] != "Duka" || sf["body_font"] != "Inter" || sf["corners"] != "soft" {
		t.Fatalf("storefront: %d %v", w.Code, sf)
	}

	pool.Exec(ctx, `UPDATE core.orgs SET suspended_at = now() WHERE id::text = $1`, orgID)
	if w := get("/public/catalog?key="+key.Key, ""); w.Code != 402 {
		t.Fatalf("suspended shop: %d", w.Code)
	}
	pool.Exec(ctx, `UPDATE core.orgs SET suspended_at = NULL WHERE id::text = $1`, orgID)

	h.counts = map[string]int{key.ID: perMinute}
	h.window = time.Now()
	if w := get("/public/catalog?key="+key.Key, ""); w.Code != 429 {
		t.Fatalf("over the limit: %d", w.Code)
	}
	h.counts = nil

	// Keys are the owner's: an admin can't revoke one (owner rule 2026-12-03).
	revoke := func(role string) int {
		r := httptest.NewRequest("DELETE", "/orgs/shop-keys/"+key.ID, nil)
		r.SetPathValue("id", key.ID)
		r = r.WithContext(auth.WithClaims(r.Context(), &auth.Claims{OrgID: orgID, Role: role}))
		rw := httptest.NewRecorder()
		h.Revoke(rw, r)
		return rw.Code
	}
	if code := revoke("admin"); code != 403 {
		t.Fatalf("an admin revoked a key: %d", code)
	}
	if code := revoke("owner"); code != 204 {
		t.Fatalf("revoke: %d", code)
	}
	if w := get("/public/catalog?key="+key.Key, ""); w.Code != 401 {
		t.Fatalf("revoked key still works: %d", w.Code)
	}
}

func TestShopQuoteOrderAndTrack(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set in CI")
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
	var orgID string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, currency) VALUES ('Duka', $1, 'KES') RETURNING id::text`,
		fmt.Sprintf("duka2-%d", time.Now().UnixNano())).Scan(&orgID)
	key := "fpk_" + strings.Repeat("a", 30) + fmt.Sprint(time.Now().UnixNano()%1e9)
	pool.Exec(ctx, `INSERT INTO core.shop_keys (org_id, name, key) VALUES ($1::uuid, 'Web', $2)`, orgID, key)

	var gotBody string
	inventory := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b := new(bytes.Buffer)
		b.ReadFrom(r.Body)
		gotBody = b.String()
		switch {
		case r.Method == "POST" && r.URL.Path == "/shop/quote":
			if r.Header.Get("Content-Type") != "application/json" {
				w.WriteHeader(415)
				return
			}
			w.Write([]byte(`{"lines":[],"total_cents":70000,"problems":[]}`))
		case r.Method == "POST" && r.URL.Path == "/shop/orders":
			w.WriteHeader(409)
			w.Write([]byte(`{"detail":{"message":"some items can't be ordered","problems":[{"product_id":"p1","reason":"not enough in stock"}]}}`))
		case r.URL.Path == "/shop/orders/11111111-2222-3333-4444-555555555555" && r.URL.Query().Get("token") == "tok":
			w.Write([]byte(`{"number":"W1","status":"placed"}`))
		default:
			w.WriteHeader(404)
			w.Write([]byte(`{"detail":"order not found"}`))
		}
	}))
	defer inventory.Close()
	h := &Handlers{Pool: pool, Issuer: auth.NewIssuer(strings.Repeat("s", 32), time.Hour), InventoryURL: inventory.URL}
	call := func(hf http.HandlerFunc, method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "text/plain") // a page skipping the preflight
		if i := strings.Index(path, "/public/orders/"); i >= 0 {
			r.SetPathValue("id", strings.SplitN(path[i+len("/public/orders/"):], "?", 2)[0])
		}
		w := httptest.NewRecorder()
		hf(w, r)
		return w
	}

	w := call(h.Quote, "POST", "/public/quote?key="+key, `{"lines":[{"product_id":"p1","quantity":2}]}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"currency":"KES"`) || !strings.Contains(gotBody, `"quantity":2`) {
		t.Fatalf("quote: %d %s (inventory got %s)", w.Code, w.Body, gotBody)
	}
	if w := call(h.Quote, "POST", "/public/quote?key="+key, `not json`); w.Code != 400 {
		t.Fatalf("bad body: %d", w.Code)
	}
	w = call(h.PlaceOrder, "POST", "/public/orders?key="+key, `{"lines":[]}`)
	if w.Code != 409 || !strings.Contains(w.Body.String(), `"reason":"not enough in stock"`) || !strings.Contains(w.Body.String(), `"error":"some items can't be ordered"`) {
		t.Fatalf("refused order: %d %s", w.Code, w.Body)
	}
	w = call(h.Track, "GET", "/public/orders/11111111-2222-3333-4444-555555555555?key="+key+"&token=tok", "")
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || !strings.Contains(w.Body.String(), `"number":"W1"`) {
		t.Fatalf("track: %d %s", w.Code, w.Body)
	}
	if w := call(h.Track, "GET", "/public/orders/11111111-2222-3333-4444-555555555555?key="+key+"&token=nope", ""); w.Code != 404 {
		t.Fatalf("wrong token: %d", w.Code)
	}
	for i := 0; i < orderPerMinute-1; i++ {
		call(h.PlaceOrder, "POST", "/public/orders?key="+key, `{}`)
	}
	if w := call(h.PlaceOrder, "POST", "/public/orders?key="+key, `{}`); w.Code != 429 {
		t.Fatalf("order flood not limited: %d", w.Code)
	}
}

func TestShopPayUsesTheStoredOrder(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set in CI")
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
	n := time.Now().UnixNano()
	var orgID, userID string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, currency) VALUES ('Duka', $1, 'KES') RETURNING id::text`, fmt.Sprintf("duka3-%d", n)).Scan(&orgID)
	pool.QueryRow(ctx, `INSERT INTO core.users (email) VALUES ($1) RETURNING id::text`, fmt.Sprintf("owner%d@duka.test", n)).Scan(&userID)
	pool.Exec(ctx, `INSERT INTO core.memberships (org_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'owner')`, orgID, userID)
	key := fmt.Sprintf("fpk_pay%d", n)
	pool.Exec(ctx, `INSERT INTO core.shop_keys (org_id, name, key) VALUES ($1::uuid, 'Web', $2)`, orgID, key)

	status, fulfilment := "placed", "pickup"
	inventory := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/shop/orders/11111111-2222-3333-4444-555555555555/checkout" && r.URL.Query().Get("token") == "tok" {
			fmt.Fprintf(w, `{"number":"W1","status":%q,"fulfilment":%q,"total_cents":70000,"email":"","lines":[{"product_id":"p1","quantity":2,"unit_price_cents":35000}]}`, status, fulfilment)
			return
		}
		if r.Method == "POST" && r.URL.Path == "/shop/donations" {
			w.WriteHeader(201)
			w.Write([]byte(`{"id":"d1","token":"t","number":"D1"}`))
			return
		}
		w.WriteHeader(404)
		w.Write([]byte(`{"detail":"order not found"}`))
	}))
	defer inventory.Close()
	var sent map[string]any
	invoicing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&sent)
		w.WriteHeader(201)
		w.Write([]byte(`{"redirect_url":"https://checkout.paystack.com/x","invoice_number":"WEB-W1"}`))
	}))
	defer invoicing.Close()
	h := &Handlers{Pool: pool, Issuer: auth.NewIssuer(strings.Repeat("s", 32), time.Hour), InventoryURL: inventory.URL, InvoicingURL: invoicing.URL}
	pay := func(token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/public/orders/x/pay?key="+key+"&token="+token, strings.NewReader(`{"total_cents":1,"lines":[]}`))
		r.SetPathValue("id", "11111111-2222-3333-4444-555555555555")
		w := httptest.NewRecorder()
		h.Pay(w, r)
		return w
	}
	w := pay("tok")
	if w.Code != 201 || !strings.Contains(w.Body.String(), "checkout.paystack.com") {
		t.Fatalf("pay: %d %s", w.Code, w.Body)
	}
	if sent["total_cents"] != float64(70000) || sent["currency"] != "KES" || sent["fallback_email"] != fmt.Sprintf("owner%d@duka.test", n) ||
		sent["order_id"] != "11111111-2222-3333-4444-555555555555" || len(sent["lines"].([]any)) != 1 {
		t.Fatalf("Invoicing got %v (the page's body must be ignored)", sent)
	}
	if sent["donation"] != false {
		t.Fatalf("an order isn't a donation: %v", sent["donation"])
	}
	// A donation is paid the same way; Invoicing is told it's one.
	fulfilment = "donation"
	if w := pay("tok"); w.Code != 201 || sent["donation"] != true {
		t.Fatalf("donation pay: %d %v", w.Code, sent["donation"])
	}
	fulfilment = "pickup"
	dw := httptest.NewRecorder()
	h.Donate(dw, httptest.NewRequest("POST", "/public/donations?key="+key, strings.NewReader(`{"amount_cents":100000,"name":"Amina"}`)))
	if dw.Code != 201 || !strings.Contains(dw.Body.String(), `"token":"t"`) {
		t.Fatalf("donate: %d %s", dw.Code, dw.Body)
	}
	if w := pay("wrong"); w.Code != 404 {
		t.Fatalf("wrong token: %d", w.Code)
	}
	status = "paid"
	if w := pay("tok"); w.Code != 409 {
		t.Fatalf("paid order paid again: %d", w.Code)
	}
}

type sentMail struct{ to, subject, body string }
type fakeMailer struct{ sent []sentMail }

func (f *fakeMailer) Send(to, subject, body string) error {
	f.sent = append(f.sent, sentMail{to, subject, body})
	return nil
}

func TestShopperEmails(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set in CI")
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
	var orgID string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, currency) VALUES ('Mama Duka', $1, 'KES') RETURNING id::text`,
		fmt.Sprintf("mail-%d", time.Now().UnixNano())).Scan(&orgID)
	f := &fakeMailer{}
	m := &Mail{Pool: pool, Mailer: f}
	pay := `{"number":"W1","status":"paid","email":"w@x.test","customer_name":"Wanjiru","fulfilment":"pickup","total_cents":70000}`
	if err := m.Deliver(ctx, "e1", orgID, "inventory.shop_order.updated", []byte(pay)); err != nil {
		t.Fatal(err)
	}
	ready := strings.Replace(strings.Replace(pay, `"paid"`, `"ready"`, 1), `"pickup"`, `"delivery"`, 1)
	m.Deliver(ctx, "e2", orgID, "inventory.shop_order.updated", []byte(ready))
	m.Deliver(ctx, "e3", orgID, "inventory.shop_order.updated", []byte(strings.Replace(pay, `"w@x.test"`, `""`, 1)))
	if len(f.sent) != 2 || f.sent[0].to != "w@x.test" || !strings.Contains(f.sent[0].subject, "Order W1 is paid · Mama Duka") ||
		!strings.HasPrefix(f.sent[0].body, "Hello,\n") || strings.Contains(f.sent[0].body, "Wanjiru") || !strings.Contains(f.sent[0].body, "KES 700.00") ||
		!strings.Contains(f.sent[1].body, "on its way") {
		t.Fatalf("emails: %+v", f.sent)
	}
	// A donation: no "we've got your order" while unpaid, a thank-you receipt once paid.
	gift := strings.Replace(strings.Replace(pay, `"pickup"`, `"donation"`, 1), `"W1"`, `"D1"`, 1)
	m.Deliver(ctx, "e4", orgID, "inventory.shop_order.updated", []byte(strings.Replace(gift, `"paid"`, `"placed"`, 1)))
	m.Deliver(ctx, "e5", orgID, "inventory.shop_order.updated", []byte(gift))
	if len(f.sent) != 3 || !strings.Contains(f.sent[2].subject, "Thank you for your donation") ||
		!strings.Contains(f.sent[2].body, "KES 700.00") || !strings.Contains(f.sent[2].body, "receipt (D1)") {
		t.Fatalf("donation emails: %+v", f.sent[2:])
	}
	// Anyone can place an order: a 4th "placed" to one address within the hour isn't sent; "paid" still is.
	placed := strings.Replace(strings.Replace(pay, `"paid"`, `"placed"`, 1), `"w@x.test"`, `"spam@x.test"`, 1)
	for _, to := range []string{"spam@", "spam@", "spam@", "SPAM@"} { // the cap ignores case
		if err := m.Deliver(ctx, "p", orgID, "inventory.shop_order.updated", []byte(strings.Replace(placed, "spam@", to, 1))); err != nil {
			t.Fatal(err)
		}
	}
	m.Deliver(ctx, "p5", orgID, "inventory.shop_order.updated", []byte(strings.Replace(placed, `"placed"`, `"paid"`, 1)))
	if len(f.sent) != 7 || !strings.Contains(f.sent[5].subject, "received, not paid yet") || !strings.Contains(f.sent[6].subject, "is paid") {
		t.Fatalf("placed cap: %+v", f.sent[3:])
	}
}

func TestPublicListingsPhotosAndViewings(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set in CI")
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
	var orgID string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, currency) VALUES ('Nyumba', $1, 'KES') RETURNING id::text`,
		fmt.Sprintf("nyumba-%d", time.Now().UnixNano())).Scan(&orgID)
	key := "fpk_" + strings.Repeat("b", 30) + fmt.Sprint(time.Now().UnixNano()%1e9)
	pool.Exec(ctx, `INSERT INTO core.shop_keys (org_id, name, key) VALUES ($1::uuid, 'Web', $2)`, orgID, key)

	issuer := auth.NewIssuer(strings.Repeat("s", 32), time.Hour)
	const unit = "11111111-2222-3333-4444-555555555555"
	var seen *auth.Claims
	properties := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen, _ = issuer.Verify(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		switch {
		case r.URL.Path == "/shop/listings":
			w.Write([]byte(`[{"id":"` + unit + `","title":"A2, Jacaranda Court","photos":[{"n":1,"is_360":true,"sha":"ab"}]}]`))
		case r.URL.Path == "/shop/listings/"+unit+"/photos/1":
			w.Header().Set("Content-Type", "image/webp")
			w.Write([]byte("RIFF"))
		case r.Method == "POST" && r.URL.Path == "/shop/viewings":
			w.WriteHeader(201)
			w.Write([]byte(`{"id":"r1","status":"new"}`))
		default:
			w.WriteHeader(404)
			w.Write([]byte(`{"detail":"no photo"}`))
		}
	}))
	defer properties.Close()
	h := &Handlers{Pool: pool, Issuer: issuer, PropertiesURL: properties.URL}

	call := func(hf http.HandlerFunc, method, path string, vals map[string]string, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		for k, v := range vals {
			r.SetPathValue(k, v)
		}
		w := httptest.NewRecorder()
		hf(w, r)
		return w
	}
	w := call(h.Listings, "GET", "/public/listings?key="+key, nil, "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"currency":"KES"`) || !strings.Contains(w.Body.String(), `"listings":[{"id":"`+unit) {
		t.Fatalf("listings: %d %s", w.Code, w.Body)
	}
	if seen == nil || seen.Via != Via || seen.OrgID != orgID {
		t.Fatalf("Properties got %+v", seen)
	}
	if w := call(h.Listings, "GET", "/public/listings", nil, ""); w.Code != 401 {
		t.Fatalf("no key: %d", w.Code)
	}
	w = call(h.ListingPhoto, "GET", "/public/listings/"+unit+"/photos/1?key="+key, map[string]string{"id": unit, "n": "1"}, "")
	if w.Code != 200 || w.Header().Get("Content-Type") != "image/webp" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("photo: %d %v", w.Code, w.Header())
	}
	for _, n := range []string{"2", "x", "0"} {
		if w := call(h.ListingPhoto, "GET", "/public/listings/"+unit+"/photos/"+n+"?key="+key, map[string]string{"id": unit, "n": n}, ""); w.Code != 404 {
			t.Fatalf("photo %s: %d", n, w.Code)
		}
	}
	w = call(h.Viewing, "POST", "/public/viewings?key="+key, nil, `{"unit_id":"`+unit+`","name":"Baraka","phone":"0700"}`)
	if w.Code != 201 || !strings.Contains(w.Body.String(), `"status":"new"`) {
		t.Fatalf("viewing: %d %s", w.Code, w.Body)
	}
	// A Friday without the app says so instead of failing oddly.
	h.PropertiesURL = ""
	if w := call(h.Listings, "GET", "/public/listings?key="+key, nil, ""); w.Code != 404 {
		t.Fatalf("no app: %d", w.Code)
	}
}

func TestDurationMinutes(t *testing.T) {
	for name, want := range map[string]int{"30 min ride": 30, "1 hour": 60, "Jetski 1.5 hrs": 90, "1 hour 30 mins": 90, "2h tour": 120} {
		if got := durationMinutes(name); got == nil || *got != want {
			t.Fatalf("%q: %v, want %d", name, got, want)
		}
	}
	for _, name := range []string{"Sunset tour", "Hire 2 people", "Helmet"} {
		if got := durationMinutes(name); got != nil {
			t.Fatalf("%q: %d, want none", name, *got)
		}
	}
}

func TestPublicRentalsAvailabilityAndHireRequests(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set in CI")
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
	var orgID string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, currency) VALUES ('Beach', $1, 'KES') RETURNING id::text`,
		fmt.Sprintf("beach-%d", time.Now().UnixNano())).Scan(&orgID)
	key := "fpk_" + strings.Repeat("c", 30) + fmt.Sprint(time.Now().UnixNano()%1e9)
	pool.Exec(ctx, `INSERT INTO core.shop_keys (org_id, name, key) VALUES ($1::uuid, 'Web', $2)`, orgID, key)

	issuer := auth.NewIssuer(strings.Repeat("s", 32), time.Hour)
	var asked string
	fleets := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/shop/rentals":
			w.Write([]byte(`[{"kind":"jetski","label":"Jet ski","count":3}]`))
		case r.URL.Path == "/shop/rentals/availability":
			asked = r.URL.RawQuery
			w.Write([]byte(`{"free":2}`))
		case r.Method == "POST" && r.URL.Path == "/shop/hire-requests":
			w.WriteHeader(201)
			w.Write([]byte(`{"id":"r1","number":"H0A0B0C0D"}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer fleets.Close()
	inventory := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`[{"id":"p1","name":"Jetski","variant_name":"30 min","kind":"service","price_cents":300000,"image_sha":null},
			{"id":"p2","name":"Sunscreen","kind":"product","price_cents":50000,"image_sha":"ab"}]`))
	}))
	defer inventory.Close()
	h := &Handlers{Pool: pool, Issuer: issuer, FleetsURL: fleets.URL, InventoryURL: inventory.URL}

	call := func(hf http.HandlerFunc, method, path, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		hf(w, httptest.NewRequest(method, path, strings.NewReader(body)))
		return w
	}
	w := call(h.Rentals, "GET", "/public/rentals?key="+key, "")
	want := `{"currency":"KES","kinds":[{"kind":"jetski","label":"Jet ski","count":3}],"packages":[{"id":"p1","name":"Jetski 30 min","price_cents":300000,"image_sha":null,"duration_minutes":30}]}`
	if w.Code != 200 || strings.TrimSpace(w.Body.String()) != want {
		t.Fatalf("rentals: %d %s", w.Code, w.Body)
	}
	w = call(h.Availability, "GET", "/public/rentals/availability?key="+key+"&kind=jetski&from=2030-01-01T10:00:00%2B03:00&to=2030-01-01T11:00:00%2B03:00", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"free":2`) || strings.Contains(asked, "key=") || !strings.Contains(asked, "kind=jetski") {
		t.Fatalf("availability: %d %s (asked %s)", w.Code, w.Body, asked)
	}
	w = call(h.HireRequest, "POST", "/public/hire-requests?key="+key, `{"kind":"jetski","from":"2030-01-01T10:00:00+03:00","to":"2030-01-01T11:00:00+03:00","name":"Amina","phone":"0711","terms_accepted":true}`)
	if w.Code != 201 || !strings.Contains(w.Body.String(), `"number":"H0A0B0C0D"`) {
		t.Fatalf("hire request: %d %s", w.Code, w.Body)
	}
	// Inventory gone: the machines still show; no Fleets: say so.
	h.InventoryURL = ""
	if w := call(h.Rentals, "GET", "/public/rentals?key="+key, ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"packages":[]`) {
		t.Fatalf("no inventory: %d %s", w.Code, w.Body)
	}
	h.FleetsURL = ""
	if w := call(h.Rentals, "GET", "/public/rentals?key="+key, ""); w.Code != 404 {
		t.Fatalf("no fleets: %d", w.Code)
	}
}

func TestPublicMenuRoomsAndStays(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set in CI")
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
	var orgID string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, currency) VALUES ('Lodge', $1, 'KES') RETURNING id::text`,
		fmt.Sprintf("lodge-%d", time.Now().UnixNano())).Scan(&orgID)
	key := "fpk_" + strings.Repeat("h", 30) + fmt.Sprint(time.Now().UnixNano()%1e9)
	pool.Exec(ctx, `INSERT INTO core.shop_keys (org_id, name, key) VALUES ($1::uuid, 'Web', $2)`, orgID, key)

	issuer := auth.NewIssuer(strings.Repeat("s", 32), time.Hour)
	var seen *auth.Claims
	var query string
	hosp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen, _ = issuer.Verify(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		switch {
		case r.URL.Path == "/shop/menu":
			w.Write([]byte(`[{"id":"m1","name":"Pilau","price_cents":45000}]`))
		case r.URL.Path == "/shop/rooms":
			w.Write([]byte(`[{"id":"r1","name":"101","rate_cents":600000}]`))
		case r.URL.Path == "/shop/rooms/availability":
			query = r.URL.RawQuery
			w.Write([]byte(`{"free":["r1"]}`))
		case r.URL.Path == "/shop/menu/11111111-2222-3333-4444-555555555555/photos/1":
			w.Header().Set("Content-Type", "image/png")
			w.Write([]byte("PNG"))
		case r.Method == "POST" && r.URL.Path == "/shop/stays":
			w.WriteHeader(201)
			w.Write([]byte(`{"id":"b1","status":"requested"}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer hosp.Close()
	h := &Handlers{Pool: pool, Issuer: issuer, HospitalityURL: hosp.URL}
	call := func(hf http.HandlerFunc, method, path, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		hf(w, httptest.NewRequest(method, path, strings.NewReader(body)))
		return w
	}
	if w := call(h.Menu, "GET", "/public/menu?key="+key, ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"currency":"KES"`) ||
		!strings.Contains(w.Body.String(), `"items":[{"id":"m1"`) {
		t.Fatalf("menu: %d %s", w.Code, w.Body)
	}
	if seen == nil || seen.Via != Via || seen.OrgID != orgID {
		t.Fatalf("Hospitality got %+v", seen)
	}
	if w := call(h.Rooms, "GET", "/public/rooms?key="+key, ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"rooms":[{"id":"r1"`) {
		t.Fatalf("rooms: %d %s", w.Code, w.Body)
	}
	w := call(h.RoomsFree, "GET", "/public/rooms/availability?key="+key+"&check_in=2026-12-20&check_out=2026-12-22&evil=1", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"free":["r1"]`) || query != "check_in=2026-12-20&check_out=2026-12-22" {
		t.Fatalf("availability: %d %s (asked %q)", w.Code, w.Body, query)
	}
	w = call(h.Stay, "POST", "/public/stays?key="+key, `{"room_id":"r1","check_in":"2026-12-20","check_out":"2026-12-22","name":"A","phone":"0700"}`)
	if w.Code != 201 || !strings.Contains(w.Body.String(), `"requested"`) {
		t.Fatalf("stay: %d %s", w.Code, w.Body)
	}
	pr := httptest.NewRequest("GET", "/public/menu/11111111-2222-3333-4444-555555555555/photos/1?key="+key, nil)
	pr.SetPathValue("id", "11111111-2222-3333-4444-555555555555")
	pr.SetPathValue("n", "1")
	pw := httptest.NewRecorder()
	h.HospitalityPhoto("menu")(pw, pr)
	if pw.Code != 200 || pw.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("dish photo: %d %v", pw.Code, pw.Header())
	}
	h.HospitalityURL = ""
	if w := call(h.Menu, "GET", "/public/menu?key="+key, ""); w.Code != 404 {
		t.Fatalf("no app: %d", w.Code)
	}
}

// My Store: a website sells from one branch: its calls carry the branch,
// its storefront shows the branch's details, and a new key for the same
// site keeps it.
func TestWebsiteSellsFromABranch(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set in CI")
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
	var orgID, east, elsewhere string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, currency) VALUES ('Duka', $1, 'KES') RETURNING id::text`,
		fmt.Sprintf("duka3-%d", time.Now().UnixNano())).Scan(&orgID)
	pool.QueryRow(ctx, `INSERT INTO core.locations (org_id, name, address, phone, hours) VALUES ($1, 'East', 'Jogoo Rd', '+254 711 000 000', 'Mon-Sat 8-8') RETURNING id::text`, orgID).Scan(&east)
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug) VALUES ('Other', $1) RETURNING id::text`, fmt.Sprintf("other-%d", time.Now().UnixNano())).Scan(&elsewhere)
	pool.QueryRow(ctx, `SELECT id::text FROM core.locations WHERE org_id = $1`, elsewhere).Scan(&elsewhere) // its Main
	key := "fpk_" + strings.Repeat("b", 30) + fmt.Sprint(time.Now().UnixNano()%1e9)
	var keyID string
	pool.QueryRow(ctx, `INSERT INTO core.shop_keys (org_id, name, key, origins) VALUES ($1::uuid, 'Web', $2, '{https://duka.example}') RETURNING id::text`, orgID, key).Scan(&keyID)

	var sawLocation string
	inventory := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sawLocation = r.Header.Get("Friday-Location")
		w.Write([]byte(`{"lines":[],"total_cents":0,"problems":[]}`))
	}))
	defer inventory.Close()
	h := &Handlers{Pool: pool, Issuer: auth.NewIssuer(strings.Repeat("s", 32), time.Hour), InventoryURL: inventory.URL}
	asOwner := func(method, path, body string, hf http.HandlerFunc, id string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body)).WithContext(
			auth.WithClaims(ctx, &auth.Claims{OrgID: orgID, Role: "owner"}))
		r.SetPathValue("id", id)
		w := httptest.NewRecorder()
		hf(w, r)
		return w
	}
	if w := asOwner("PATCH", "/orgs/shop-keys/"+keyID, `{"location_id":"`+elsewhere+`"}`, h.SetLocation, keyID); w.Code != 400 {
		t.Fatalf("another business's branch: %d", w.Code)
	}
	if w := asOwner("PATCH", "/orgs/shop-keys/"+keyID, `{"location_id":"`+east+`"}`, h.SetLocation, keyID); w.Code != 204 {
		t.Fatalf("set the branch: %d %s", w.Code, w.Body)
	}
	pub := func(hf http.HandlerFunc, method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		w := httptest.NewRecorder()
		hf(w, r)
		return w
	}
	if w := pub(h.Quote, "POST", "/public/quote?key="+key, `{"lines":[]}`); w.Code != 200 || sawLocation != east {
		t.Fatalf("the shop's call carries the branch: %d %q", w.Code, sawLocation)
	}
	if w := pub(h.Storefront, "GET", "/public/storefront?key="+key, ""); !strings.Contains(w.Body.String(), `"store":{"name":"East","address":"Jogoo Rd","phone":"+254 711 000 000","hours":"Mon-Sat 8-8"}`) {
		t.Fatalf("storefront: %s", w.Body)
	}
	w := asOwner("POST", "/orgs/shop-keys", `{"name":"Web 2","origins":["https://duka.example","https://www.duka.co.ke"]}`, h.Create, "")
	if w.Code != 201 || !strings.Contains(w.Body.String(), `"location_id":"`+east+`"`) {
		t.Fatalf("a new key for the same site keeps its branch: %d %s", w.Code, w.Body)
	}
	if w := asOwner("PATCH", "/orgs/shop-keys/"+keyID, `{"location_id":""}`, h.SetLocation, keyID); w.Code != 204 {
		t.Fatalf("back to all stock: %d", w.Code)
	}
	if w := pub(h.Storefront, "GET", "/public/storefront?key="+key, ""); strings.Contains(w.Body.String(), `"store"`) {
		t.Fatalf("no branch, no store: %s", w.Body)
	}
}

// docs/PLAN-ONLINE-FOOD-ORDERS.md: paying a food order asks Hospitality for
// the stored order (never the page's) and hands Invoicing its bill_ref, so
// the payment closes the Hospitality bill. No Hospitality: not on offer.
func TestFoodOrderPayUsesHospitalitysOrder(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set in CI")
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
	n := time.Now().UnixNano()
	var orgID string
	pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, currency) VALUES ('Mama', $1, 'KES') RETURNING id::text`, fmt.Sprintf("mama-%d", n)).Scan(&orgID)
	key := fmt.Sprintf("fpk_food%d", n)
	pool.Exec(ctx, `INSERT INTO core.shop_keys (org_id, name, key) VALUES ($1::uuid, 'Web', $2)`, orgID, key)

	const id = "21111111-2222-3333-4444-555555555555"
	var asked string
	hosp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = r.Method + " " + r.URL.Path
		if r.URL.Path == "/shop/food-orders/"+id+"/checkout" && r.URL.Query().Get("token") == "tok" {
			fmt.Fprintf(w, `{"number":"A1B2","status":"placed","fulfilment":"food","total_cents":14000,"bill_ref":"hospitality:order:%s","lines":[{"name":"Chapati","quantity":2,"unit_price_cents":7000}]}`, id)
			return
		}
		w.WriteHeader(404)
		w.Write([]byte(`{"detail":"order not found"}`))
	}))
	defer hosp.Close()
	var sent map[string]any
	invoicing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&sent)
		w.WriteHeader(201)
		w.Write([]byte(`{"redirect_url":"https://checkout.paystack.com/y","invoice_number":"WEB-A1B2"}`))
	}))
	defer invoicing.Close()
	h := &Handlers{Pool: pool, Issuer: auth.NewIssuer(strings.Repeat("s", 32), time.Hour), HospitalityURL: hosp.URL, InvoicingURL: invoicing.URL}
	pay := func(h *Handlers, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/public/food-orders/x/pay?key="+key+"&token="+token, strings.NewReader(`{"total_cents":1}`))
		r.SetPathValue("id", id)
		w := httptest.NewRecorder()
		h.PayFood(w, r)
		return w
	}
	if w := pay(h, "tok"); w.Code != 201 || !strings.Contains(w.Body.String(), "checkout.paystack.com") {
		t.Fatalf("pay: %d %s", w.Code, w.Body)
	}
	if asked != "GET /shop/food-orders/"+id+"/checkout" || sent["bill_ref"] != "hospitality:order:"+id || sent["total_cents"] != float64(14000) ||
		sent["order_id"] != id || sent["donation"] != false {
		t.Fatalf("asked %q, Invoicing got %v", asked, sent)
	}
	if w := pay(h, "wrong"); w.Code != 404 {
		t.Fatalf("wrong token: %d", w.Code)
	}
	if w := pay(&Handlers{Pool: pool, Issuer: h.Issuer, InvoicingURL: invoicing.URL}, "tok"); w.Code != 404 {
		t.Fatalf("no Hospitality on this Friday: %d", w.Code)
	}
}
