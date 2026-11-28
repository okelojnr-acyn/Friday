package org

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
	"github.com/acyn-innovation/friday/kernel/internal/db"
	"github.com/acyn-innovation/friday/kernel/internal/sealed"
)

// fakeDigitax answers GET /etims-info for the key "good" only.
func fakeDigitax(t *testing.T, pin string) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/etims-info" || r.Header.Get("X-API-Key") != "good" {
			w.WriteHeader(http.StatusUnauthorized)
			w.Write([]byte(`{"message":"invalid key","code":"unauthorized"}`))
			return
		}
		w.Write([]byte(`{"business_id":"business_01ABC","tax_pin":"` + pin + `","branch_office_name":"Head Office"}`))
	}))
	old := DigitaxURL
	DigitaxURL = srv.URL
	t.Cleanup(func() { DigitaxURL = old; srv.Close() })
}

func TestDigitaxEtimsInfoChecksTheKey(t *testing.T) {
	fakeDigitax(t, "P051234567X")
	info, err := DigitaxEtimsInfo(context.Background(), "good")
	if err != nil || info.BusinessID != "business_01ABC" || info.TaxPIN != "P051234567X" {
		t.Fatalf("good key: %v %+v", err, info)
	}
	if _, err := DigitaxEtimsInfo(context.Background(), "bad"); err == nil || strings.Contains(err.Error(), "bad") {
		t.Fatalf("bad key: %v (the error must not echo the key)", err)
	}
	if digitaxPINMismatch(info, "p051234567x") != "" || digitaxPINMismatch(info, "A000000000B") == "" {
		t.Fatal("PIN comparison")
	}
}

func TestDigitaxSettingsAndFridayHostManaged(t *testing.T) {
	dsn := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set on CI")
		}
		t.Skip("KERNEL_TEST_DATABASE_URL not set")
	}
	fakeDigitax(t, "P051234567X")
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
	if err := pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, tax_profile) VALUES ('Duka', 'duka-' || gen_random_uuid(), '{"tax_pin":"P051234567X"}') RETURNING id::text`).Scan(&orgID); err != nil {
		t.Fatal(err)
	}
	box, _ := sealed.New(base64.StdEncoding.EncodeToString([]byte(strings.Repeat("k", 32))))
	e := &Etims{Pool: pool, InternalToken: "tok", Automation: true, PublicURL: "https://shop.example/kernel", Box: box}
	// The keys are sealed at rest: never the plain value in the row.
	assertSealed := func(what string) {
		t.Helper()
		var key, secret string
		pool.QueryRow(ctx, `SELECT digitax_api_key, digitax_webhook_secret FROM core.org_etims WHERE org_id = $1`, orgID).Scan(&key, &secret)
		if key == "good" || secret == "whsec_c2VjcmV0" || !sealed.IsSealed([]byte(key)) || !sealed.IsSealed([]byte(secret)) {
			t.Fatalf("%s: DigiTax keys stored in the clear", what)
		}
	}
	call := func(h func(http.ResponseWriter, *http.Request), method, body string) (int, map[string]any) {
		r := httptest.NewRequest(method, "/", bytes.NewBufferString(body))
		r = r.WithContext(auth.WithClaims(r.Context(), &auth.Claims{OrgID: orgID, Role: "owner", Email: "owner@duka.ke", RegisteredClaims: jwt.RegisteredClaims{Subject: "u"}}))
		w := httptest.NewRecorder()
		h(w, r)
		var out map[string]any
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}

	if code, _ := call(e.Put, http.MethodPut, `{"mode":"digitax","enabled":true}`); code != 400 {
		t.Fatalf("DigiTax without a key: %d", code)
	}
	if code, out := call(e.Put, http.MethodPut, `{"mode":"digitax","digitax_api_key":"bad"}`); code != 400 {
		t.Fatalf("a key DigiTax refuses: %d %v", code, out)
	}
	if code, _ := call(e.Put, http.MethodPut, `{"mode":"digitax","digitax_api_key":"good","digitax_webhook_secret":"nope"}`); code != 400 {
		t.Fatalf("a webhook secret without whsec_: %d", code)
	}
	code, v := call(e.Put, http.MethodPut, `{"mode":"digitax","enabled":true,"digitax_api_key":"good","digitax_webhook_secret":"whsec_c2VjcmV0"}`)
	if code != 200 || v["digitax_key_set"] != true || v["digitax_secret_set"] != true || v["digitax_business_id"] != "business_01ABC" || v["managed_by"] != "business" {
		t.Fatalf("save DigiTax: %d %v", code, v)
	}
	if _, ok := v["digitax_api_key"]; ok {
		t.Fatal("the DigiTax key was sent back")
	}
	assertSealed("owner's save")
	// A CMC key saved now is sealed too.
	if code, _ := call(e.Put, http.MethodPut, `{"cmc_key":"secret-cmc"}`); code != 200 {
		t.Fatalf("save CMC key: %d", code)
	}
	var cmcStored, cmcOld string
	pool.QueryRow(ctx, `SELECT cmc_key_sealed, cmc_key FROM core.org_etims WHERE org_id = $1`, orgID).Scan(&cmcStored, &cmcOld)
	if cmcStored == "secret-cmc" || !sealed.IsSealed([]byte(cmcStored)) {
		t.Fatal("CMC key stored in the clear")
	}
	// A kernel from before sealing reads only cmc_key: rolled back, it must
	// see no key (and refuse to send), never the sealed text.
	if cmcOld != "" {
		t.Fatalf("cmc_key holds %q after a sealed save; a rolled-back kernel would send it to KRA", cmcOld)
	}
	var logged int
	pool.QueryRow(ctx, `SELECT count(*) FROM core.org_etims_log WHERE org_id = $1 AND actor = 'owner@duka.ke' AND change LIKE '%DigiTax key replaced%' AND change NOT LIKE '%good%'`, orgID).Scan(&logged)
	if logged != 1 {
		t.Fatalf("the change was not logged: %d", logged)
	}

	r := httptest.NewRequest(http.MethodGet, "/internal/etims/"+orgID, nil)
	r.SetPathValue("org_id", orgID)
	r.Header.Set("Authorization", "Bearer tok")
	w := httptest.NewRecorder()
	e.GetInternal(w, r)
	var internal map[string]any
	json.Unmarshal(w.Body.Bytes(), &internal)
	if internal["digitax_api_key"] != "good" || internal["digitax_webhook_secret"] != "whsec_c2VjcmV0" || internal["cmc_key"] != "secret-cmc" ||
		internal["mode"] != "digitax" || internal["public_url"] != "https://shop.example/kernel" {
		t.Fatalf("internal: %v", internal)
	}
	r = httptest.NewRequest(http.MethodGet, "/internal/etims-digitax", nil)
	r.Header.Set("Authorization", "Bearer tok")
	w = httptest.NewRecorder()
	e.DigitaxOrgs(w, r)
	if !strings.Contains(w.Body.String(), orgID) {
		t.Fatalf("DigiTax orgs: %s", w.Body.String())
	}

	// Friday Host staff take over: the owner can no longer change it.
	if _, err := SetDigitaxManaged(ctx, pool, box, orgID, "good", "whsec_c2VjcmV0", "Amina", true); err != nil {
		t.Fatal(err)
	}
	assertSealed("Friday Host's setup")
	code, v = call(e.Get, http.MethodGet, "")
	if code != 200 || v["managed_by"] != "platform" || v["enabled"] != true {
		t.Fatalf("managed: %d %v", code, v)
	}
	if code, _ := call(e.Put, http.MethodPut, `{"enabled":false}`); code != http.StatusForbidden {
		t.Fatalf("owner edits a managed setup: %d", code)
	}
	if err := ReleaseDigitax(ctx, pool, orgID, "Amina"); err != nil {
		t.Fatal(err)
	}
	code, v = call(e.Get, http.MethodGet, "")
	if code != 200 || v["managed_by"] != "business" || v["digitax_key_set"] != false || v["enabled"] != false {
		t.Fatalf("handed back: %d %v", code, v)
	}
	pool.QueryRow(ctx, `SELECT count(*) FROM core.org_etims_log WHERE org_id = $1 AND actor = 'Friday Host: Amina'`, orgID).Scan(&logged)
	if logged != 2 {
		t.Fatalf("staff changes logged: %d", logged)
	}

	// Keys stored plain (before FRIDAY_SECRETS_KEY, or by an earlier
	// kernel) are sealed at startup and still read back the same.
	if _, err := pool.Exec(ctx, `UPDATE core.org_etims SET cmc_key = 'plain-cmc', digitax_api_key = 'good', digitax_webhook_secret = 'whsec_c2VjcmV0' WHERE org_id = $1`, orgID); err != nil {
		t.Fatal(err)
	}
	if n, err := SealEtims(ctx, pool, box); err != nil || n < 1 {
		t.Fatalf("seal plain eTIMS keys: %d %v", n, err)
	}
	assertSealed("startup sealing")
	var cmc, cmcLeft string
	pool.QueryRow(ctx, `SELECT cmc_key_sealed, cmc_key FROM core.org_etims WHERE org_id = $1`, orgID).Scan(&cmc, &cmcLeft)
	if !sealed.IsSealed([]byte(cmc)) || cmcLeft != "" {
		t.Fatal("CMC key still plain (or left in cmc_key) after sealing")
	}
	w = httptest.NewRecorder()
	r = httptest.NewRequest(http.MethodGet, "/internal/etims/"+orgID, nil)
	r.SetPathValue("org_id", orgID)
	r.Header.Set("Authorization", "Bearer tok")
	e.GetInternal(w, r)
	internal = map[string]any{}
	json.Unmarshal(w.Body.Bytes(), &internal)
	if internal["cmc_key"] != "plain-cmc" || internal["digitax_api_key"] != "good" {
		t.Fatalf("read back after sealing: %v", internal)
	}
}
