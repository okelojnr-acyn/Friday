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

// fakeKRA answers /selectInitOsdcInfo like KRA's sample (spec 3.3.1) for
// serial "dvcv1130" and refuses any other; it records what it was sent.
func fakeKRA(t *testing.T, tin, branch string) *[]map[string]string {
	t.Helper()
	var seen []map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		json.NewDecoder(r.Body).Decode(&body)
		body["path"] = r.URL.Path
		body["h_tin"] = r.Header.Get("tin")
		seen = append(seen, body)
		if body["dvcSrlNo"] != "dvcv1130" {
			json.NewEncoder(w).Encode(map[string]any{"resultCd": "901", "resultMsg": "It is not valid device", "resultDt": "20261223120000", "data": nil})
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"resultCd": "000", "resultMsg": "It is succeeded", "resultDt": "20261223120000",
			"data": map[string]any{"info": map[string]any{"tin": tin, "taxprNm": "Taxpayer1130", "bhfId": branch, "bhfNm": "Headquarter",
				"dvcId": "9999911300000001", "sdcId": "KRACU013000001", "mrcNo": "WIS01000150", "cmcKey": "f0b9831bd2334874b7ec815e40347bc4"}}})
	}))
	old := OSCUServers["sandbox"]
	OSCUServers["sandbox"] = srv.URL + "/etims-api"
	t.Cleanup(func() { OSCUServers["sandbox"] = old; srv.Close() })
	return &seen
}

func TestOSCUInitializeReadsKRAsAnswer(t *testing.T) {
	seen := fakeKRA(t, "A123456789Z", "00")
	dev, err := OSCUInitialize(context.Background(), OSCUServers["sandbox"], "A123456789Z", "00", "dvcv1130")
	if err != nil {
		t.Fatal(err)
	}
	if dev.CMCKey != "f0b9831bd2334874b7ec815e40347bc4" || dev.SDCID != "KRACU013000001" || dev.MRCNo != "WIS01000150" || dev.TIN != "A123456789Z" {
		t.Fatalf("device %+v", dev)
	}
	if got := (*seen)[0]; got["path"] != "/etims-api/selectInitOsdcInfo" || got["tin"] != "A123456789Z" || got["bhfId"] != "00" || got["h_tin"] != "A123456789Z" {
		t.Fatalf("request %v", got)
	}
	_, err = OSCUInitialize(context.Background(), OSCUServers["sandbox"], "A123456789Z", "00", "wrong")
	if err == nil || !strings.Contains(err.Error(), "901") || !strings.Contains(err.Error(), "not valid device") {
		t.Fatalf("refusal: %v", err)
	}
	if _, err := OSCUInitialize(context.Background(), "http://127.0.0.1:1", "A123456789Z", "00", "dvcv1130"); err == nil || !strings.Contains(err.Error(), "could not reach") {
		t.Fatalf("unreachable: %v", err)
	}
}

func TestEtimsInitializeStoresTheSealedKey(t *testing.T) {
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
	var orgID string
	if err := pool.QueryRow(ctx, `INSERT INTO core.orgs (name, slug, tax_profile) VALUES ('Duka', 'duka-' || gen_random_uuid(), '{"tax_pin":"P051234567X"}') RETURNING id::text`).Scan(&orgID); err != nil {
		t.Fatal(err)
	}
	box, _ := sealed.New(base64.StdEncoding.EncodeToString([]byte(strings.Repeat("k", 32))))
	e := &Etims{Pool: pool, InternalToken: "tok", Box: box}
	call := func(h func(http.ResponseWriter, *http.Request), method, body, role string) (int, map[string]any) {
		r := httptest.NewRequest(method, "/", bytes.NewBufferString(body))
		r = r.WithContext(auth.WithClaims(r.Context(), &auth.Claims{OrgID: orgID, Role: role, Email: "owner@duka.ke", RegisteredClaims: jwt.RegisteredClaims{Subject: "u"}}))
		w := httptest.NewRecorder()
		h(w, r)
		var out map[string]any
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}

	// Nothing saved yet: no serial.
	if code, out := call(e.Initialize, http.MethodPost, "", "owner"); code != 400 || !strings.Contains(out["error"].(string), "serial") {
		t.Fatalf("no serial: %d %v", code, out)
	}
	if code, _ := call(e.Put, http.MethodPut, `{"mode":"oscu","environment":"sandbox","branch_id":"00","device_serial":"dvcv1130"}`, "owner"); code != 200 {
		t.Fatalf("save serial: %d", code)
	}
	if code, _ := call(e.Initialize, http.MethodPost, "", "member"); code != 403 {
		t.Fatalf("a member initialised the device: %d", code)
	}
	// KRA answers for another PIN: refused, nothing stored.
	fakeKRA(t, "A999999999Z", "00")
	if code, out := call(e.Initialize, http.MethodPost, "", "owner"); code != 400 || !strings.Contains(out["error"].(string), "A999999999Z") {
		t.Fatalf("other PIN: %d %v", code, out)
	}
	fakeKRA(t, "P051234567X", "00")
	code, v := call(e.Initialize, http.MethodPost, "", "owner")
	if code != 200 || v["cmc_key_set"] != true || v["device_sdc_id"] != "KRACU013000001" || v["device_mrc_no"] != "WIS01000150" ||
		v["kra_taxpayer_name"] != "Taxpayer1130" || v["device_initialized_at"] == nil {
		t.Fatalf("initialise: %d %v", code, v)
	}
	if _, ok := v["cmc_key"]; ok {
		t.Fatal("the CMC key was sent back")
	}
	var plain, stored string
	pool.QueryRow(ctx, `SELECT cmc_key, cmc_key_sealed FROM core.org_etims WHERE org_id = $1`, orgID).Scan(&plain, &stored)
	if plain != "" || !sealed.IsSealed([]byte(stored)) || strings.Contains(stored, "f0b9831b") {
		t.Fatal("CMC key not sealed at rest")
	}
	var logged int
	pool.QueryRow(ctx, `SELECT count(*) FROM core.org_etims_log WHERE org_id = $1 AND change LIKE 'device initialised%' AND change NOT LIKE '%f0b9831b%'`, orgID).Scan(&logged)
	if logged != 1 {
		t.Fatalf("initialisation not logged: %d", logged)
	}
	// The apps get the key and the receipt details.
	r := httptest.NewRequest(http.MethodGet, "/internal/etims/"+orgID, nil)
	r.SetPathValue("org_id", orgID)
	r.Header.Set("Authorization", "Bearer tok")
	w := httptest.NewRecorder()
	e.GetInternal(w, r)
	var internal map[string]any
	json.Unmarshal(w.Body.Bytes(), &internal)
	if internal["cmc_key"] != "f0b9831bd2334874b7ec815e40347bc4" || internal["device_sdc_id"] != "KRACU013000001" || internal["device_mrc_no"] != "WIS01000150" {
		t.Fatalf("internal: %v", internal)
	}
	// The background sender lists it only with automation on and sending enabled.
	listed := func(e *Etims, token string) (int, bool) {
		r := httptest.NewRequest(http.MethodGet, "/internal/etims-oscu", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		e.OSCUOrgs(w, r)
		var out struct {
			OrgIDs []string `json:"org_ids"`
		}
		json.Unmarshal(w.Body.Bytes(), &out)
		for _, id := range out.OrgIDs {
			if id == orgID {
				return w.Code, true
			}
		}
		return w.Code, false
	}
	on := &Etims{Pool: pool, InternalToken: "tok", Box: box, Automation: true}
	if _, yes := listed(on, "tok"); yes {
		t.Fatal("listed while automatic sending is off")
	}
	if code, _ := call(on.Put, http.MethodPut, `{"enabled":true}`, "owner"); code != 200 {
		t.Fatalf("turn sending on: %d", code)
	}
	if _, yes := listed(on, "tok"); !yes {
		t.Fatal("the OSCU business isn't listed for the sender")
	}
	if _, yes := listed(e, "tok"); yes {
		t.Fatal("listed on a server without automation")
	}
	if code, _ := listed(on, "wrong"); code != http.StatusUnauthorized {
		t.Fatalf("wrong token: %d", code)
	}
	if code, _ := call(on.Put, http.MethodPut, `{"enabled":false}`, "owner"); code != 200 {
		t.Fatalf("turn sending off: %d", code)
	}
	// DigiTax needs no device.
	if code, _ := call(e.Put, http.MethodPut, `{"mode":"digitax"}`, "owner"); code != 200 {
		t.Fatalf("switch to DigiTax: %d", code)
	}
	if code, _ := call(e.Initialize, http.MethodPost, "", "owner"); code != 400 {
		t.Fatalf("initialised a DigiTax business: %d", code)
	}
}
