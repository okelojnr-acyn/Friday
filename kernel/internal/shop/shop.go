// Package shop is the public side of a business's online shop (Friday
// Host's STOREFRONT-PLAN.md, Commerce slice 1): shop keys, made by owners
// and admins, and a read-only catalogue anyone can fetch with one.
//
// A shop key is public by design (it sits in the shop's page code). It
// only reads what a shopper may see: names, prices, categories, photos
// and whether something is in stock. Never costs, quantities, suppliers
// or people. The kernel turns the key into a short "shop" token for the
// business and asks Inventory, which answers shop tokens on /shop/* only.
package shop

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
	"github.com/acyn-innovation/friday/kernel/internal/org"
)

// Via marks a shop token (Claims.Via); Inventory answers it on /shop/*.
const Via = "shop"

// perMinute caps catalogue calls per key (Caddy in front also limits
// each visitor).
const perMinute = 600

type Handlers struct {
	Pool   *pgxpool.Pool
	Issuer *auth.Issuer
	// InventoryURL, InvoicingURL, PropertiesURL, FleetsURL and
	// HospitalityURL are the apps' own addresses (registry).
	InventoryURL, InvoicingURL, PropertiesURL, FleetsURL, HospitalityURL string
	HTTP                                                                 *http.Client
	// Reaches says whether a business has an app on (org.AppsOn); a
	// website can't book a stay in an app its owner turned off. nil: all.
	Reaches func(ctx context.Context, orgID, app string) bool
	// PublicURL is the kernel's public address (the uploaded logo's URL).
	PublicURL string

	mu     sync.Mutex
	window time.Time
	counts map[string]int
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// KeyView is a shop key as its owners see it.
type KeyView struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Key       string    `json:"key"`
	Origins   []string  `json:"origins"`
	CreatedAt time.Time `json:"created_at"`
	// The branch this website sells from ("" = the business's stock as a whole).
	LocationID string `json:"location_id"`
}

func owner(w http.ResponseWriter, r *http.Request) (*auth.Claims, bool) {
	c, ok := auth.FromContext(r.Context())
	if !ok || c.Via != "" || c.Role != "owner" {
		writeError(w, http.StatusForbidden, "only the owner manages shop keys")
		return nil, false
	}
	return c, true
}

// List (GET /orgs/shop-keys): the business's keys still in use.
func (h *Handlers) List(w http.ResponseWriter, r *http.Request) {
	c, ok := owner(w, r)
	if !ok {
		return
	}
	rows, err := h.Pool.Query(r.Context(), `SELECT id::text, name, key, origins, created_at, coalesce(location_id::text, '') FROM core.shop_keys
		WHERE org_id::text = $1 AND revoked_at IS NULL ORDER BY created_at`, c.OrgID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	keys, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (KeyView, error) {
		var k KeyView
		return k, row.Scan(&k.ID, &k.Name, &k.Key, &k.Origins, &k.CreatedAt, &k.LocationID)
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	if keys == nil {
		keys = []KeyView{}
	}
	writeJSON(w, http.StatusOK, keys)
}

// cleanOrigins keeps "https://host[:port]" forms only; empty means any site.
func cleanOrigins(in []string) ([]string, error) {
	out := []string{}
	for _, o := range in {
		o = strings.TrimRight(strings.TrimSpace(strings.ToLower(o)), "/")
		if o == "" {
			continue
		}
		u, err := url.Parse(o)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.Path != "" || u.RawQuery != "" {
			return nil, errors.New("sites look like https://shop.example.com")
		}
		out = append(out, u.Scheme+"://"+u.Host)
	}
	if len(out) > 10 {
		return nil, errors.New("at most 10 sites per key")
	}
	return out, nil
}

// Create (POST /orgs/shop-keys {"name", "origins": [...]}): a new key.
func (h *Handlers) Create(w http.ResponseWriter, r *http.Request) {
	c, ok := owner(w, r)
	if !ok {
		return
	}
	var body struct {
		Name    string   `json:"name"`
		Origins []string `json:"origins"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || len(name) > 60 {
		name = "Online shop"
	}
	origins, err := cleanOrigins(body.Origins)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	b := make([]byte, 20)
	if _, err := rand.Read(b); err != nil {
		writeError(w, http.StatusInternalServerError, "couldn't make a key")
		return
	}
	k := KeyView{Name: name, Key: "fpk_" + hex.EncodeToString(b), Origins: origins}
	if err := h.Pool.QueryRow(r.Context(), `INSERT INTO core.shop_keys (org_id, name, key, origins, location_id) VALUES ($1::uuid, $2, $3, $4,
		  -- a new key for the same site (another domain) keeps its branch
		  (SELECT location_id FROM core.shop_keys WHERE org_id = $1::uuid AND origins && $4 AND location_id IS NOT NULL
		   ORDER BY created_at DESC LIMIT 1))
		RETURNING id::text, created_at, coalesce(location_id::text, '')`, c.OrgID, k.Name, k.Key, origins).Scan(&k.ID, &k.CreatedAt, &k.LocationID); err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	writeJSON(w, http.StatusCreated, k)
}

// Revoke (DELETE /orgs/shop-keys/{id}): stops working at once.
func (h *Handlers) Revoke(w http.ResponseWriter, r *http.Request) {
	c, ok := owner(w, r)
	if !ok {
		return
	}
	tag, err := h.Pool.Exec(r.Context(), `UPDATE core.shop_keys SET revoked_at = now()
		WHERE id::text = $1 AND org_id::text = $2 AND revoked_at IS NULL`, r.PathValue("id"), c.OrgID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "no such key")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type keyInfo struct {
	id, orgID, currency string
	location            string // the branch it sells from, or ""
	origins             []string
	suspended           bool
}

func (h *Handlers) lookup(ctx context.Context, key string) (keyInfo, error) {
	var k keyInfo
	err := h.Pool.QueryRow(ctx, `
		SELECT k.id::text, k.org_id::text, k.origins, o.currency, o.suspended_at IS NOT NULL, coalesce(k.location_id::text, '')
		FROM core.shop_keys k JOIN core.orgs o ON o.id = k.org_id
		WHERE k.key = $1 AND k.revoked_at IS NULL`, key).Scan(&k.id, &k.orgID, &k.origins, &k.currency, &k.suspended, &k.location)
	return k, err
}

// allow counts a call against the key's minute.
func (h *Handlers) allow(keyID string) bool { return h.allowN(keyID, perMinute) }

func (h *Handlers) allowN(name string, limit int) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if now := time.Now(); now.Sub(h.window) >= time.Minute || h.counts == nil {
		h.window, h.counts = now, map[string]int{}
	}
	h.counts[name]++
	return h.counts[name] <= limit
}

// public checks a request's key and site and sets its CORS headers. It
// answers the request itself (and returns false) when it may not go on.
func (h *Handlers) public(w http.ResponseWriter, r *http.Request) (keyInfo, bool) {
	// The kernel's own CORS (Friday's web only) doesn't apply here. Errors
	// carry no shop data, so any site may read why it was refused; data
	// goes only to the key's sites (set below).
	w.Header().Set("Access-Control-Allow-Origin", "*")
	key := r.URL.Query().Get("key")
	if key == "" {
		key = r.Header.Get("Friday-Key")
	}
	if !strings.HasPrefix(key, "fpk_") || len(key) > 80 {
		writeError(w, http.StatusUnauthorized, "add the shop key: ?key=fpk_...")
		return keyInfo{}, false
	}
	k, err := h.lookup(r.Context(), key)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusUnauthorized, "this shop key isn't valid (revoked?)")
		return k, false
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "try again shortly")
		return k, false
	}
	origin := r.Header.Get("Origin")
	switch {
	case origin == "", len(k.origins) == 0:
	case containsFold(k.origins, origin):
		w.Header().Set("Access-Control-Allow-Origin", origin)
	default:
		writeError(w, http.StatusForbidden, "this shop key isn't for "+origin)
		return k, false
	}
	if k.suspended {
		writeError(w, http.StatusPaymentRequired, "this shop is closed for now")
		return k, false
	}
	if !h.allow(k.id) {
		writeError(w, http.StatusTooManyRequests, "too many requests for this shop; slow down")
		return k, false
	}
	return k, true
}

func containsFold(list []string, s string) bool {
	for _, x := range list {
		if strings.EqualFold(x, s) {
			return true
		}
	}
	return false
}

// inventory asks Inventory's /shop/* for the key's business (GET, or
// POST with a JSON body).
func (h *Handlers) inventory(ctx context.Context, k keyInfo, path string, body ...[]byte) (*http.Response, error) {
	return h.app(ctx, k, h.InventoryURL, path, body...)
}

// app asks an app's /shop/* (Inventory, Invoicing) for the key's business.
func (h *Handlers) app(ctx context.Context, k keyInfo, base, path string, body ...[]byte) (*http.Response, error) {
	if name := h.appAt(base); h.Reaches != nil && name != "" && !h.Reaches(ctx, k.orgID, name) {
		return &http.Response{
			StatusCode: http.StatusNotFound,
			Status:     "404 Not Found",
			Header:     http.Header{"Content-Type": {"application/json"}},
			Body:       io.NopCloser(strings.NewReader(`{"error":"this business doesn't offer that online"}`)),
		}, nil
	}
	token, err := h.Issuer.IssueVia("shop:"+k.id, k.orgID, Via, "", Via, nil, time.Minute) // role "shop" matches no staff permission
	if err != nil {
		return nil, err
	}
	method, rd := http.MethodGet, io.Reader(nil)
	if len(body) > 0 {
		method, rd = http.MethodPost, bytes.NewReader(body[0])
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(base, "/")+path, rd)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if k.location != "" { // the app trusts it only on a shop token (via "shop")
		req.Header.Set("Friday-Location", k.location)
	}
	if rd != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := h.HTTP
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	return client.Do(req)
}

// appAt names the app at base ("" for none known).
func (h *Handlers) appAt(base string) string {
	switch base {
	case "":
		return ""
	case h.InventoryURL:
		return "inventory"
	case h.InvoicingURL:
		return "invoicing"
	case h.PropertiesURL:
		return "properties"
	case h.FleetsURL:
		return "fleets"
	case h.HospitalityURL:
		return "hospitality"
	}
	return ""
}

// Catalog (GET /public/catalog?key=fpk_...): what the shop sells.
func (h *Handlers) Catalog(w http.ResponseWriter, r *http.Request) {
	h.list(w, r, h.InventoryURL, "/shop/catalog", "products", "the shop's catalogue")
}

// Listings (GET /public/listings?key=fpk_...): the business's vacant units
// marked "Show on website" (apps/properties), for a realty site.
func (h *Handlers) Listings(w http.ResponseWriter, r *http.Request) {
	h.list(w, r, h.PropertiesURL, "/shop/listings", "listings", "the listings")
}

// list relays an app's JSON array as {"currency", <field>: [...]}.
func (h *Handlers) list(w http.ResponseWriter, r *http.Request, base, path, field, what string) {
	k, ok := h.public(w, r)
	if !ok {
		return
	}
	if base == "" {
		writeError(w, http.StatusNotFound, what+" aren't on this Friday yet")
		return
	}
	resp, err := h.app(r.Context(), k, base, path)
	if err != nil {
		writeError(w, http.StatusBadGateway, what+" isn't reachable")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		writeError(w, http.StatusBadGateway, what+" isn't reachable")
		return
	}
	var items []json.RawMessage
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(&items); err != nil {
		writeError(w, http.StatusBadGateway, what+" isn't readable")
		return
	}
	if items == nil {
		items = []json.RawMessage{}
	}
	w.Header().Set("Cache-Control", "public, max-age=30")
	writeJSON(w, http.StatusOK, map[string]any{"currency": k.currency, field: items})
}

// Image (GET /public/catalog/products/{id}/image?key=...&v=<sha>).
func (h *Handlers) Image(w http.ResponseWriter, r *http.Request) {
	h.photo(w, r, h.InventoryURL, "/shop/products/"+url.PathEscape(r.PathValue("id"))+"/image")
}

// ListingPhoto (GET /public/listings/{id}/photos/{n}?key=...&v=<sha>): a
// listed unit's photo; a 360 photo is one of them, flagged in the listing.
func (h *Handlers) ListingPhoto(w http.ResponseWriter, r *http.Request) {
	n, err := strconv.Atoi(r.PathValue("n"))
	if err != nil || n < 1 || n > 1000 {
		writeError(w, http.StatusNotFound, "no photo")
		return
	}
	h.photo(w, r, h.PropertiesURL, "/shop/listings/"+url.PathEscape(r.PathValue("id"))+"/photos/"+strconv.Itoa(n))
}

// photo relays an app's image for a public page, cached for good (the
// page asks with ?v=<sha>, which changes with the photo).
func (h *Handlers) photo(w http.ResponseWriter, r *http.Request, base, path string) {
	k, ok := h.public(w, r)
	if !ok {
		return
	}
	if len(r.PathValue("id")) != 36 || base == "" {
		writeError(w, http.StatusNotFound, "no photo")
		return
	}
	resp, err := h.app(r.Context(), k, base, path)
	if err != nil {
		writeError(w, http.StatusBadGateway, "photo not reachable")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		writeError(w, http.StatusNotFound, "no photo")
		return
	}
	ct := resp.Header.Get("Content-Type")
	if !strings.HasPrefix(ct, "image/") {
		writeError(w, http.StatusNotFound, "no photo")
		return
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	io.Copy(w, io.LimitReader(resp.Body, 8<<20))
}

// Storefront (GET /public/storefront?key=...): the shop's look (Store
// settings), for Friday Host's website templates. Only the look.
func (h *Handlers) Storefront(w http.ResponseWriter, r *http.Request) {
	k, ok := h.public(w, r)
	if !ok {
		return
	}
	var raw []byte
	if err := h.Pool.QueryRow(r.Context(), `SELECT storefront FROM core.orgs WHERE id::text = $1`, k.orgID).Scan(&raw); err != nil {
		writeError(w, http.StatusServiceUnavailable, "try again shortly")
		return
	}
	s := org.DefaultStorefront()
	json.Unmarshal(raw, &s) // fields stored win; missing ones keep the default
	org.WithLogo(r.Context(), h.Pool, h.PublicURL, k.orgID, &s)
	w.Header().Set("Cache-Control", "public, max-age=60")
	if k.location == "" {
		writeJSON(w, http.StatusOK, s)
		return
	}
	// The branch this website sells from: where to find it, and when.
	var out map[string]any
	b, _ := json.Marshal(s)
	json.Unmarshal(b, &out)
	var st struct {
		Name    string `json:"name"`
		Address string `json:"address"`
		Phone   string `json:"phone"`
		Hours   string `json:"hours"`
	}
	if h.Pool.QueryRow(r.Context(), `SELECT name, address, phone, hours FROM core.locations WHERE id::text = $1 AND org_id::text = $2`,
		k.location, k.orgID).Scan(&st.Name, &st.Address, &st.Phone, &st.Hours) == nil {
		out["store"] = st
	}
	writeJSON(w, http.StatusOK, out)
}

// SetLocation (PATCH /orgs/shop-keys/{id} {"location_id"}): which branch a
// website sells from; "" for the business's stock as a whole.
func (h *Handlers) SetLocation(w http.ResponseWriter, r *http.Request) {
	c, ok := owner(w, r)
	if !ok {
		return
	}
	var req struct {
		LocationID string `json:"location_id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	var loc *string
	if req.LocationID != "" {
		var n int
		if err := h.Pool.QueryRow(r.Context(), `SELECT count(*) FROM core.locations WHERE org_id::text = $1 AND id::text = $2`, c.OrgID, req.LocationID).Scan(&n); err != nil || n == 0 {
			writeError(w, http.StatusBadRequest, "no such location in this business")
			return
		}
		loc = &req.LocationID
	}
	tag, err := h.Pool.Exec(r.Context(), `UPDATE core.shop_keys SET location_id = $3::uuid WHERE org_id::text = $1 AND id::text = $2 AND revoked_at IS NULL`,
		c.OrgID, r.PathValue("id"), loc)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "no such shop key")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// orderPerMinute caps orders placed per key: a fake-order flood stays small.
const orderPerMinute = 30

// relay passes Inventory's answer through: its JSON object (with the
// business's currency added) or its error, so the page can say why.
func (h *Handlers) relay(w http.ResponseWriter, k keyInfo, resp *http.Response) {
	var out map[string]any
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		writeError(w, http.StatusBadGateway, "the shop didn't answer clearly")
		return
	}
	if resp.StatusCode < 300 {
		out["currency"] = k.currency
	} else if d, ok := out["detail"]; ok {
		// FastAPI's {"detail": ...}: a message, or {"message", "problems"}.
		out = map[string]any{"error": d}
		if m, ok := d.(map[string]any); ok {
			out = map[string]any{"error": m["message"], "problems": m["problems"]}
		}
	}
	writeJSON(w, resp.StatusCode, out)
}

func (h *Handlers) post(w http.ResponseWriter, r *http.Request, base, path string, orders bool) {
	k, ok := h.public(w, r)
	if !ok {
		return
	}
	if orders && !h.allowN(k.id+":order", orderPerMinute) {
		writeError(w, http.StatusTooManyRequests, "too many orders from this shop; try again in a minute")
		return
	}
	// Any Content-Type: a page may send text/plain to skip the preflight.
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32<<10))
	if err != nil || !json.Valid(body) {
		writeError(w, http.StatusBadRequest, "send JSON")
		return
	}
	if base == "" {
		writeError(w, http.StatusNotFound, "not on this Friday yet")
		return
	}
	resp, err := h.app(r.Context(), k, base, path, body)
	if err != nil {
		writeError(w, http.StatusBadGateway, "the shop isn't reachable")
		return
	}
	defer resp.Body.Close()
	h.relay(w, k, resp)
}

// Quote (POST /public/quote?key=): {"lines": [{"product_id", "quantity"}]}
// priced by Friday, with anything that can't be bought.
func (h *Handlers) Quote(w http.ResponseWriter, r *http.Request) {
	h.post(w, r, h.InventoryURL, "/shop/quote", false)
}

// PlaceOrder (POST /public/orders?key=): the basket plus who and how
// (pickup or delivery). Returns the order and its tracking token once.
func (h *Handlers) PlaceOrder(w http.ResponseWriter, r *http.Request) {
	h.post(w, r, h.InventoryURL, "/shop/orders", true)
}

// Viewing (POST /public/viewings?key=): {"unit_id", "name", "phone" or
// "email", "wanted_at"?, "note"?}: a "Book a viewing" form on a realty site.
// Lands in Properties' Requests (and CRM). Capped like orders.
func (h *Handlers) Viewing(w http.ResponseWriter, r *http.Request) {
	h.post(w, r, h.PropertiesURL, "/shop/viewings", true)
}

// Donate (POST /public/donations?key=): {"amount_cents", "name", "email"?,
// "phone"?, "note"?} -> {"id", "token", "number"}: an order with no lines,
// paid with POST /public/orders/{id}/pay like any other. Capped like orders.
func (h *Handlers) Donate(w http.ResponseWriter, r *http.Request) {
	h.post(w, r, h.InventoryURL, "/shop/donations", true)
}

// Track (GET /public/orders/{id}?key=&token=): the order, for its shopper.
func (h *Handlers) Track(w http.ResponseWriter, r *http.Request) {
	h.track(w, r, h.InventoryURL, "/shop/orders/")
}

// PlaceFoodOrder (POST /public/food-orders?key=): dishes from a restaurant
// site's menu, with who, pickup or delivery, and "online" or "collection"
// (docs/PLAN-ONLINE-FOOD-ORDERS.md). Hospitality prices it; capped like orders.
func (h *Handlers) PlaceFoodOrder(w http.ResponseWriter, r *http.Request) {
	h.post(w, r, h.HospitalityURL, "/shop/food-orders", true)
}

// TrackFood (GET /public/food-orders/{id}?key=&token=): a food order's status.
func (h *Handlers) TrackFood(w http.ResponseWriter, r *http.Request) {
	h.track(w, r, h.HospitalityURL, "/shop/food-orders/")
}

// PayFood (POST /public/food-orders/{id}/pay?key=&token=): Paystack for a
// food order; paying closes it in Hospitality and sends it to the kitchen.
func (h *Handlers) PayFood(w http.ResponseWriter, r *http.Request) {
	h.pay(w, r, h.HospitalityURL, "/shop/food-orders/")
}

func (h *Handlers) track(w http.ResponseWriter, r *http.Request, base, prefix string) {
	k, ok := h.public(w, r)
	if !ok {
		return
	}
	id, token := r.PathValue("id"), r.URL.Query().Get("token")
	if len(id) != 36 || token == "" || len(token) > 100 {
		writeError(w, http.StatusNotFound, "order not found")
		return
	}
	if base == "" {
		writeError(w, http.StatusNotFound, "not on this Friday yet")
		return
	}
	resp, err := h.app(r.Context(), k, base, prefix+url.PathEscape(id)+"?token="+url.QueryEscape(token))
	if err != nil {
		writeError(w, http.StatusBadGateway, "the shop isn't reachable")
		return
	}
	defer resp.Body.Close()
	w.Header().Set("Cache-Control", "no-store")
	h.relay(w, k, resp)
}

// Pay (POST /public/orders/{id}/pay?key=&token=): a Paystack checkout on
// the business's own account for the order Inventory stored (never the
// page's prices). Returns {"redirect_url"}; paying settles it like a till
// sale, and the order shows as paid.
func (h *Handlers) Pay(w http.ResponseWriter, r *http.Request) {
	h.pay(w, r, h.InventoryURL, "/shop/orders/")
}

func (h *Handlers) pay(w http.ResponseWriter, r *http.Request, base, prefix string) {
	k, ok := h.public(w, r)
	if !ok {
		return
	}
	if !h.allowN(k.id+":order", orderPerMinute) {
		writeError(w, http.StatusTooManyRequests, "too many payments from this shop; try again in a minute")
		return
	}
	id, token := r.PathValue("id"), r.URL.Query().Get("token")
	if len(id) != 36 || token == "" || len(token) > 100 {
		writeError(w, http.StatusNotFound, "order not found")
		return
	}
	if base == "" {
		writeError(w, http.StatusNotFound, "not on this Friday yet")
		return
	}
	resp, err := h.app(r.Context(), k, base, prefix+url.PathEscape(id)+"/checkout?token="+url.QueryEscape(token))
	if err != nil {
		writeError(w, http.StatusBadGateway, "the shop isn't reachable")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		h.relay(w, k, resp)
		return
	}
	var order struct {
		Number     string            `json:"number"`
		Status     string            `json:"status"`
		Fulfilment string            `json:"fulfilment"`
		TotalCents int64             `json:"total_cents"`
		Email      string            `json:"email"`
		Lines      []json.RawMessage `json:"lines"`
		BillRef    string            `json:"bill_ref"` // a Hospitality order's
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&order); err != nil {
		writeError(w, http.StatusBadGateway, "the shop didn't answer clearly")
		return
	}
	if order.Status != "placed" {
		writeError(w, http.StatusConflict, "this order is "+order.Status)
		return
	}
	var owner string
	h.Pool.QueryRow(r.Context(), `SELECT u.email FROM core.memberships m JOIN core.users u ON u.id = m.user_id
		WHERE m.org_id::text = $1 AND m.role = 'owner' ORDER BY m.created_at LIMIT 1`, k.orgID).Scan(&owner)
	body, _ := json.Marshal(map[string]any{
		"order_id": id, "number": order.Number, "total_cents": order.TotalCents, "lines": order.Lines,
		"email": order.Email, "currency": k.currency, "fallback_email": owner,
		"donation": order.Fulfilment == "donation", "bill_ref": order.BillRef,
	})
	pay, err := h.app(r.Context(), k, h.InvoicingURL, "/shop/checkout", body)
	if err != nil {
		writeError(w, http.StatusBadGateway, "payments aren't reachable")
		return
	}
	defer pay.Body.Close()
	h.relay(w, k, pay)
}

// Package is a hire package on a hire site: an Inventory service item sold
// online, with how long it lasts when its name says ("30 min", "1 hour").
type Package struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	PriceCents      int64   `json:"price_cents"`
	ImageSHA        *string `json:"image_sha"`
	DurationMinutes *int    `json:"duration_minutes"`
}

var durationRe = regexp.MustCompile(`(?i)(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|h)\b`)

// durationMinutes reads "30 min", "1 hour", "1.5 hrs" or "1 hour 30 min"
// from a package's name; nil when it names no time.
func durationMinutes(name string) *int {
	total := 0.0
	for _, m := range durationRe.FindAllStringSubmatch(name, -1) {
		n, _ := strconv.ParseFloat(m[1], 64)
		if strings.HasPrefix(strings.ToLower(m[2]), "h") {
			n *= 60
		}
		total += n
	}
	if total <= 0 {
		return nil
	}
	mins := int(total + 0.5)
	return &mins
}

// getJSON reads an app's /shop/* answer into v.
func (h *Handlers) getJSON(ctx context.Context, k keyInfo, base, path string, v any) error {
	resp, err := h.app(ctx, k, base, path)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New(resp.Status)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(v)
}

// Rentals (GET /public/rentals?key=): what a hire site offers. The kinds of
// machine the business hires out (Fleets, active and not in repair) with
// how many, and its packages (Inventory service items sold online).
func (h *Handlers) Rentals(w http.ResponseWriter, r *http.Request) {
	k, ok := h.public(w, r)
	if !ok {
		return
	}
	if h.FleetsURL == "" {
		writeError(w, http.StatusNotFound, "hire isn't on this Friday yet")
		return
	}
	kinds := []json.RawMessage{}
	if err := h.getJSON(r.Context(), k, h.FleetsURL, "/shop/rentals", &kinds); err != nil {
		writeError(w, http.StatusBadGateway, "the hire desk isn't reachable")
		return
	}
	packages := []Package{}
	if h.InventoryURL != "" {
		var items []struct {
			Package
			Kind        string `json:"kind"`
			VariantName string `json:"variant_name"`
		}
		// No catalogue (Inventory down) still shows the machines.
		if h.getJSON(r.Context(), k, h.InventoryURL, "/shop/catalog", &items) == nil {
			for _, it := range items {
				if it.Kind != "service" {
					continue
				}
				p := it.Package
				if it.VariantName != "" {
					p.Name += " " + it.VariantName
				}
				p.DurationMinutes = durationMinutes(p.Name)
				packages = append(packages, p)
			}
		}
	}
	if kinds == nil {
		kinds = []json.RawMessage{}
	}
	w.Header().Set("Cache-Control", "public, max-age=30")
	writeJSON(w, http.StatusOK, map[string]any{"currency": k.currency, "kinds": kinds, "packages": packages})
}

// Availability (GET /public/rentals/availability?key=&kind=&from=&to=):
// {"free": n}, how many machines of the kind are free for the whole time
// (Hire's overlap rule: not out, booked or in repair). Capped like orders.
func (h *Handlers) Availability(w http.ResponseWriter, r *http.Request) {
	k, ok := h.public(w, r)
	if !ok {
		return
	}
	if !h.allowN(k.id+":order", orderPerMinute) {
		writeError(w, http.StatusTooManyRequests, "too many questions from this shop; try again in a minute")
		return
	}
	if h.FleetsURL == "" {
		writeError(w, http.StatusNotFound, "hire isn't on this Friday yet")
		return
	}
	q := r.URL.Query()
	pass := url.Values{"kind": {q.Get("kind")}, "from": {q.Get("from")}, "to": {q.Get("to")}}
	resp, err := h.app(r.Context(), k, h.FleetsURL, "/shop/rentals/availability?"+pass.Encode())
	if err != nil {
		writeError(w, http.StatusBadGateway, "the hire desk isn't reachable")
		return
	}
	defer resp.Body.Close()
	w.Header().Set("Cache-Control", "no-store")
	h.relay(w, k, resp)
}

// HireRequest (POST /public/hire-requests?key=): {"kind", "package_id"?,
// "from", "to", "people"?, "name", "phone" or "email", "note"?,
// "terms_accepted": true} -> {"id", "number"}. A request on Fleets' board
// (and a CRM deal); staff confirm it. Capped like orders.
func (h *Handlers) HireRequest(w http.ResponseWriter, r *http.Request) {
	h.post(w, r, h.FleetsURL, "/shop/hire-requests", true)
}

// Menu (GET /public/menu?key=): dishes and drinks marked "Show on website"
// in Hospitality (apps/hospitality), for a restaurant or hotel site.
func (h *Handlers) Menu(w http.ResponseWriter, r *http.Request) {
	h.list(w, r, h.HospitalityURL, "/shop/menu", "items", "the menu")
}

// Rooms (GET /public/rooms?key=): rooms marked "Show on website".
func (h *Handlers) Rooms(w http.ResponseWriter, r *http.Request) {
	h.list(w, r, h.HospitalityURL, "/shop/rooms", "rooms", "the rooms")
}

// RoomsFree (GET /public/rooms/availability?key=&check_in=&check_out=):
// {"free": [room ids]}, the listed rooms free on every night of the stay.
func (h *Handlers) RoomsFree(w http.ResponseWriter, r *http.Request) {
	k, ok := h.public(w, r)
	if !ok {
		return
	}
	if !h.allowN(k.id+":order", orderPerMinute) {
		writeError(w, http.StatusTooManyRequests, "too many questions from this site; try again in a minute")
		return
	}
	if h.HospitalityURL == "" {
		writeError(w, http.StatusNotFound, "rooms aren't on this Friday yet")
		return
	}
	q := r.URL.Query()
	pass := url.Values{"check_in": {q.Get("check_in")}, "check_out": {q.Get("check_out")}}
	resp, err := h.app(r.Context(), k, h.HospitalityURL, "/shop/rooms/availability?"+pass.Encode())
	if err != nil {
		writeError(w, http.StatusBadGateway, "the front desk isn't reachable")
		return
	}
	defer resp.Body.Close()
	w.Header().Set("Cache-Control", "no-store")
	h.relay(w, k, resp)
}

// HospitalityPhoto (GET /public/menu/{id}/photos/{n} and
// /public/rooms/{id}/photos/{n}, ?key=&v=<sha>): a listed dish's or room's photo.
func (h *Handlers) HospitalityPhoto(what string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		n, err := strconv.Atoi(r.PathValue("n"))
		if err != nil || n < 1 || n > 1000 {
			writeError(w, http.StatusNotFound, "no photo")
			return
		}
		h.photo(w, r, h.HospitalityURL, "/shop/"+what+"/"+url.PathEscape(r.PathValue("id"))+"/photos/"+strconv.Itoa(n))
	}
}

// Stay (POST /public/stays?key=): {"room_id", "check_in", "check_out",
// "guests", "name", "phone" or "email", "note"?}: "Book a stay" on a site.
// Holds the room until the business confirms; capped like orders.
func (h *Handlers) Stay(w http.ResponseWriter, r *http.Request) {
	h.post(w, r, h.HospitalityURL, "/shop/stays", true)
}
