package org

import (
	"context"
	"encoding/json"
	"github.com/acyn-innovation/friday/kernel/internal/sealed"
	"github.com/acyn-innovation/friday/kernel/internal/svcauth"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
)

// Etims is the eTIMS section of Business settings: how this business
// reaches KRA's electronic tax invoice system. GET and PUT /orgs/etims,
// owners and admins only. The CMC key KRA issues at device
// initialisation is a credential: it is stored, never sent back
// (cmc_key_set says whether there is one).
type Etims struct {
	Pool *pgxpool.Pool
	// InternalToken guards GET /internal/etims/{org_id}, which the
	// Invoicing app reads (with the CMC key) to talk to KRA.
	InternalToken string
	// Automation is on only when the server sets ETIMS_AUTOMATION=1
	// (after the production checks). Until then sales are filed by hand
	// in KRA's eTIMS portal and "enabled" cannot be switched on.
	Automation bool
	// PublicURL is this Friday's public address, handed to the apps so
	// DigiTax can call back (<PublicURL>/external/webhooks/digitax/<org>).
	PublicURL string
	// Box seals the CMC and DigiTax keys at rest (FRIDAY_SECRETS_KEY);
	// nil stores them plain, as integration credentials do without a key.
	Box *sealed.Box
}

// SealEtims seals eTIMS keys still stored plain (rows from before
// FRIDAY_SECRETS_KEY, or before this kernel sealed them). Startup, like
// integrations.SealAll; no-op without a key.
func SealEtims(ctx context.Context, pool *pgxpool.Pool, box *sealed.Box) (int, error) {
	if box == nil {
		return 0, nil
	}
	rows, err := pool.Query(ctx, `SELECT org_id::text, cmc_key, digitax_api_key, digitax_webhook_secret FROM core.org_etims
		WHERE cmc_key <> '' OR digitax_api_key <> '' OR digitax_webhook_secret <> ''`) // cmc_key holds only plain values
	if err != nil {
		return 0, err
	}
	type row struct{ org, cmc, key, secret string }
	var todo []row
	for rows.Next() {
		var x row
		if rows.Scan(&x.org, &x.cmc, &x.key, &x.secret) == nil &&
			(plainText(x.cmc) || plainText(x.key) || plainText(x.secret)) {
			todo = append(todo, x)
		}
	}
	rows.Close()
	n := 0
	for _, x := range todo {
		vals := []string{x.cmc, x.key, x.secret}
		for i, v := range vals {
			if plainText(v) {
				if vals[i], err = box.SealText(v); err != nil {
					return n, err
				}
			}
		}
		// The sealed CMC key moves to cmc_key_sealed (see migration 0031).
		// Only if unchanged since read: a save in between already sealed it.
		if _, err := pool.Exec(ctx, `UPDATE core.org_etims
			SET cmc_key_sealed = CASE WHEN $5 = '' THEN cmc_key_sealed ELSE $5 END, cmc_key = '',
			    digitax_api_key = $6, digitax_webhook_secret = $7
			WHERE org_id::text = $1 AND cmc_key = $2 AND digitax_api_key = $3 AND digitax_webhook_secret = $4`,
			x.org, x.cmc, x.key, x.secret, vals[0], vals[1], vals[2]); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

func plainText(s string) bool { return s != "" && !sealed.IsSealed([]byte(s)) }

type etimsView struct {
	Enabled      bool   `json:"enabled"`
	Environment  string `json:"environment"`
	Mode         string `json:"mode"`
	BranchID     string `json:"branch_id"`
	DeviceSerial string `json:"device_serial"`
	VSCUURL      string `json:"vscu_url"`
	CMCKeySet    bool   `json:"cmc_key_set"`
	// What KRA confirmed at device initialisation (POST /orgs/etims/initialize).
	DeviceSDCID         string     `json:"device_sdc_id"`
	DeviceMRCNo         string     `json:"device_mrc_no"`
	KRATaxpayerName     string     `json:"kra_taxpayer_name"`
	KRABranchName       string     `json:"kra_branch_name"`
	DeviceInitializedAt *time.Time `json:"device_initialized_at"`
	// DigiTax (mode "digitax"): the key and webhook secret are write-only;
	// the business id comes from DigiTax when the key is saved.
	DigitaxKeySet     bool   `json:"digitax_key_set"`
	DigitaxSecretSet  bool   `json:"digitax_secret_set"`
	DigitaxBusinessID string `json:"digitax_business_id"`
	// business, platform (Friday Host staff) or partner (reserved).
	ManagedBy string `json:"managed_by"`
	// AutomationAvailable: this server may send sales to KRA itself.
	AutomationAvailable bool       `json:"automation_available"`
	UpdatedAt           *time.Time `json:"updated_at"`
	// From Tax settings, shown so the owner sees what KRA will be told.
	TaxPIN string `json:"tax_pin"`
}

var (
	branchIDRe     = regexp.MustCompile(`^[0-9]{2}$`)
	deviceSerialRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,100}$`) // KRA: up to 100
)

func etimsCaller(w http.ResponseWriter, r *http.Request) (*auth.Claims, bool) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		writeSettingsJSON(w, http.StatusUnauthorized, map[string]string{"error": "missing or invalid token"})
		return nil, false
	}
	if claims.Via != "" || (claims.Role != "owner" && claims.Role != "admin") {
		writeSettingsJSON(w, http.StatusForbidden, map[string]string{"error": "only owners and admins see eTIMS settings"})
		return nil, false
	}
	return claims, true
}

func (e *Etims) load(r *http.Request, orgID string) (etimsView, error) {
	v := etimsView{Environment: "sandbox", Mode: "oscu", BranchID: "00", ManagedBy: "business", AutomationAvailable: e.Automation}
	var cmc string
	var updated time.Time
	err := e.Pool.QueryRow(r.Context(), `
		SELECT enabled, environment, mode, branch_id, device_serial, vscu_url, cmc_key || cmc_key_sealed, updated_at,
		       digitax_api_key <> '', digitax_webhook_secret <> '', digitax_business_id, managed_by,
		       device_sdc_id, device_mrc_no, kra_taxpayer_name, kra_branch_name, device_initialized_at
		FROM core.org_etims WHERE org_id = $1`, orgID,
	).Scan(&v.Enabled, &v.Environment, &v.Mode, &v.BranchID, &v.DeviceSerial, &v.VSCUURL, &cmc, &updated,
		&v.DigitaxKeySet, &v.DigitaxSecretSet, &v.DigitaxBusinessID, &v.ManagedBy,
		&v.DeviceSDCID, &v.DeviceMRCNo, &v.KRATaxpayerName, &v.KRABranchName, &v.DeviceInitializedAt)
	switch {
	case err == pgx.ErrNoRows:
	case err != nil:
		return v, err
	default:
		v.CMCKeySet = cmc != ""
		v.UpdatedAt = &updated
	}
	var raw []byte
	if err := e.Pool.QueryRow(r.Context(), `SELECT tax_profile FROM core.orgs WHERE id = $1`, orgID).Scan(&raw); err != nil {
		return v, err
	}
	tax := DefaultTaxProfile()
	json.Unmarshal(raw, &tax)
	v.TaxPIN = tax.TaxPIN
	return v, nil
}

func (e *Etims) Get(w http.ResponseWriter, r *http.Request) {
	claims, ok := etimsCaller(w, r)
	if !ok {
		return
	}
	orgID := claims.OrgID
	v, err := e.load(r, orgID)
	if err != nil {
		writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read the eTIMS settings"})
		return
	}
	writeSettingsJSON(w, http.StatusOK, v)
}

func (e *Etims) Put(w http.ResponseWriter, r *http.Request) {
	claims, ok := etimsCaller(w, r)
	if !ok {
		return
	}
	orgID := claims.OrgID
	var req struct {
		Enabled      *bool   `json:"enabled"`
		Environment  *string `json:"environment"`
		Mode         *string `json:"mode"`
		BranchID     *string `json:"branch_id"`
		DeviceSerial *string `json:"device_serial"`
		VSCUURL      *string `json:"vscu_url"`
		CMCKey       *string `json:"cmc_key"`
		ClearCMCKey  bool    `json:"clear_cmc_key"`
		// Write-only: only a non-empty value replaces the stored one.
		DigitaxAPIKey        *string `json:"digitax_api_key"`
		DigitaxWebhookSecret *string `json:"digitax_webhook_secret"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil {
		writeSettingsJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request body"})
		return
	}
	cur, err := e.load(r, orgID)
	if err != nil {
		writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read the eTIMS settings"})
		return
	}
	bad := func(msg string) {
		writeSettingsJSON(w, http.StatusBadRequest, map[string]string{"error": msg})
	}
	if cur.ManagedBy != "business" {
		writeSettingsJSON(w, http.StatusForbidden, map[string]string{"error": "Friday Host manages eTIMS for this business; ask Friday Host support to change it"})
		return
	}
	before := cur
	if req.Enabled != nil {
		cur.Enabled = *req.Enabled
	}
	if req.Environment != nil {
		cur.Environment = strings.TrimSpace(*req.Environment)
	}
	if cur.Environment != "sandbox" && cur.Environment != "production" {
		bad("environment is sandbox or production")
		return
	}
	if req.Mode != nil {
		cur.Mode = strings.ToLower(strings.TrimSpace(*req.Mode))
	}
	if cur.Mode != "oscu" && cur.Mode != "vscu" && cur.Mode != "digitax" {
		bad("mode is OSCU (online), VSCU (virtual sales control unit) or DigiTax")
		return
	}
	if req.BranchID != nil {
		cur.BranchID = strings.TrimSpace(*req.BranchID)
	}
	if !branchIDRe.MatchString(cur.BranchID) {
		bad("the branch ID is two digits; the head office is 00")
		return
	}
	if req.DeviceSerial != nil {
		cur.DeviceSerial = strings.TrimSpace(*req.DeviceSerial)
	}
	if cur.DeviceSerial != "" && !deviceSerialRe.MatchString(cur.DeviceSerial) {
		bad("the device serial is letters, digits, - and _, up to 100")
		return
	}
	if req.VSCUURL != nil {
		cur.VSCUURL = strings.TrimSpace(*req.VSCUURL)
	}
	if cur.VSCUURL != "" {
		u, err := url.Parse(cur.VSCUURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			bad("the VSCU address is a URL like http://192.168.1.20:8088")
			return
		}
	}
	var cmc *string
	if req.ClearCMCKey {
		empty := ""
		cmc = &empty
		cur.CMCKeySet = false
	} else if req.CMCKey != nil && strings.TrimSpace(*req.CMCKey) != "" {
		k := strings.TrimSpace(*req.CMCKey)
		if len(k) > 200 {
			bad("the CMC key is too long")
			return
		}
		cmc = &k
		cur.CMCKeySet = true
	}
	var dtKey, dtSecret *string
	if req.DigitaxAPIKey != nil && strings.TrimSpace(*req.DigitaxAPIKey) != "" {
		k := strings.TrimSpace(*req.DigitaxAPIKey)
		info, err := DigitaxEtimsInfo(r.Context(), k)
		if err != nil {
			bad(err.Error())
			return
		}
		if msg := digitaxPINMismatch(info, cur.TaxPIN); msg != "" {
			bad(msg)
			return
		}
		dtKey = &k
		cur.DigitaxKeySet = true
		cur.DigitaxBusinessID = info.BusinessID
	}
	if req.DigitaxWebhookSecret != nil && strings.TrimSpace(*req.DigitaxWebhookSecret) != "" {
		s := strings.TrimSpace(*req.DigitaxWebhookSecret)
		if !strings.HasPrefix(s, "whsec_") || len(s) > 200 {
			bad("the DigiTax webhook secret starts with whsec_ (DigiTax Dashboard, Integrations)")
			return
		}
		dtSecret = &s
		cur.DigitaxSecretSet = true
	}
	if cur.Enabled && !e.Automation {
		bad("sending sales to KRA automatically is not switched on for this server yet; file them in the eTIMS portal and record each invoice number in Friday")
		return
	}
	if cur.Enabled {
		switch {
		case cur.TaxPIN == "":
			bad("add the business's KRA PIN under Tax first")
			return
		case cur.Mode == "digitax" && (!cur.DigitaxKeySet || cur.DigitaxBusinessID == ""):
			bad("paste the business's DigiTax API key first")
			return
		case cur.Mode == "digitax":
		case cur.DeviceSerial == "":
			bad("add the device serial number KRA approved")
			return
		case cur.Mode == "vscu" && cur.VSCUURL == "":
			bad("VSCU needs the address of the VSCU on your network")
			return
		}
	}
	failed := func() {
		writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not save the eTIMS settings"})
	}
	// Keys go in sealed (FRIDAY_SECRETS_KEY), like integration credentials.
	for _, p := range []*string{cmc, dtKey, dtSecret} {
		if p != nil {
			if *p, err = e.Box.SealText(*p); err != nil {
				failed()
				return
			}
		}
	}
	// A sealed CMC key goes to cmc_key_sealed with cmc_key emptied, so a
	// rolled-back kernel sees no key rather than the sealed text (0031);
	// a plain one (no FRIDAY_SECRETS_KEY) stays in cmc_key as before.
	var cmcPlain, cmcSealed *string
	if cmc != nil {
		empty := ""
		if sealed.IsSealed([]byte(*cmc)) {
			cmcPlain, cmcSealed = &empty, cmc
		} else {
			cmcPlain, cmcSealed = cmc, &empty
		}
	}
	tx, err := e.Pool.Begin(r.Context())
	if err != nil {
		failed()
		return
	}
	defer tx.Rollback(r.Context())
	if _, err := tx.Exec(r.Context(), `
		INSERT INTO core.org_etims (org_id, enabled, environment, mode, branch_id, device_serial, vscu_url, cmc_key,
		       digitax_api_key, digitax_webhook_secret, digitax_business_id, cmc_key_sealed, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, ''), COALESCE($9, ''), COALESCE($10, ''), $11, COALESCE($12, ''), now())
		ON CONFLICT (org_id) DO UPDATE SET enabled = $2, environment = $3, mode = $4, branch_id = $5,
		       device_serial = $6, vscu_url = $7, cmc_key = COALESCE($8, core.org_etims.cmc_key),
		       cmc_key_sealed = COALESCE($12, core.org_etims.cmc_key_sealed),
		       digitax_api_key = COALESCE($9, core.org_etims.digitax_api_key),
		       digitax_webhook_secret = COALESCE($10, core.org_etims.digitax_webhook_secret),
		       digitax_business_id = $11, updated_at = now()`,
		orgID, cur.Enabled, cur.Environment, cur.Mode, cur.BranchID, cur.DeviceSerial, cur.VSCUURL, cmcPlain,
		dtKey, dtSecret, cur.DigitaxBusinessID, cmcSealed); err != nil {
		failed()
		return
	}
	if change := etimsChanges(before, cur, cmc != nil, dtKey != nil, dtSecret != nil); change != "" {
		if err := logEtims(r.Context(), tx, orgID, claims.Email, change); err != nil {
			failed()
			return
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		failed()
		return
	}
	v, err := e.load(r, orgID)
	if err != nil {
		writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read the eTIMS settings"})
		return
	}
	writeSettingsJSON(w, http.StatusOK, v)
}

// GetInternal serves the full eTIMS configuration, CMC key included, to
// Friday's own apps (Bearer KERNEL_EVENTS_TOKEN), never to a browser.
func (e *Etims) GetInternal(w http.ResponseWriter, r *http.Request) {
	if !svcauth.Bearer(r, e.InternalToken) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	orgID := r.PathValue("org_id")
	v, err := e.load(r, orgID)
	if err != nil {
		writeSettingsJSON(w, http.StatusNotFound, map[string]string{"error": "organisation not found"})
		return
	}
	var cmc, dtKey, dtSecret, name string
	var raw []byte
	var inclusive bool
	e.Pool.QueryRow(r.Context(), `SELECT COALESCE(NULLIF(cmc_key, ''), cmc_key_sealed), digitax_api_key, digitax_webhook_secret FROM core.org_etims WHERE org_id = $1`, orgID).Scan(&cmc, &dtKey, &dtSecret)
	for _, p := range []*string{&cmc, &dtKey, &dtSecret} {
		if *p, err = e.Box.OpenText(*p); err != nil {
			writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not open the stored eTIMS keys"})
			return
		}
	}
	e.Pool.QueryRow(r.Context(), `SELECT name, tax_profile, prices_include_tax FROM core.orgs WHERE id = $1`, orgID).Scan(&name, &raw, &inclusive)
	tax := DefaultTaxProfile()
	json.Unmarshal(raw, &tax)
	writeSettingsJSON(w, http.StatusOK, map[string]any{
		"enabled":              v.Enabled && e.Automation,
		"environment":          v.Environment,
		"mode":                 v.Mode,
		"branch_id":            v.BranchID,
		"device_serial":        v.DeviceSerial,
		"vscu_url":             v.VSCUURL,
		"cmc_key":              cmc,
		"device_sdc_id":        v.DeviceSDCID,
		"device_mrc_no":        v.DeviceMRCNo,
		"tax_pin":              v.TaxPIN,
		"business_name":        name,
		"vat_registered":       tax.VATRegistered,
		"default_code":         tax.DefaultCode,
		"rates":                tax.Rates,
		"prices_include_tax":   inclusive,
		"automation_available": e.Automation,
		// DigiTax: the key decides the business; callbacks come back to
		// <public_url>/external/webhooks/digitax/<org id>.
		"digitax_api_key":        dtKey,
		"digitax_webhook_secret": dtSecret,
		"digitax_business_id":    v.DigitaxBusinessID,
		"managed_by":             v.ManagedBy,
		"public_url":             e.PublicURL,
	})
}

// DigitaxOrgs lists the businesses whose sales Invoicing's background
// loop sends to DigiTax (GET /internal/etims-digitax, Bearer token).
func (e *Etims) DigitaxOrgs(w http.ResponseWriter, r *http.Request) {
	if !svcauth.Bearer(r, e.InternalToken) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	ids := []string{}
	if e.Automation {
		rows, err := e.Pool.Query(r.Context(), `
			SELECT org_id::text FROM core.org_etims
			WHERE enabled AND mode = 'digitax' AND digitax_api_key <> '' ORDER BY org_id`)
		if err != nil {
			writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read the eTIMS settings"})
			return
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				ids = append(ids, id)
			}
		}
	}
	writeSettingsJSON(w, http.StatusOK, map[string]any{"org_ids": ids})
}

// OSCUOrgs lists the businesses whose sales Invoicing's background loop
// sends straight to KRA (OSCU or VSCU): automatic sending on, a device key
// stored (GET /internal/etims-oscu, Bearer token). Empty unless this server
// allows automation.
func (e *Etims) OSCUOrgs(w http.ResponseWriter, r *http.Request) {
	if !svcauth.Bearer(r, e.InternalToken) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	ids := []string{}
	if e.Automation {
		rows, err := e.Pool.Query(r.Context(), `
			SELECT org_id::text FROM core.org_etims
			WHERE enabled AND mode IN ('oscu', 'vscu') AND (cmc_key <> '' OR cmc_key_sealed <> '') ORDER BY org_id`)
		if err != nil {
			writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read the eTIMS settings"})
			return
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				ids = append(ids, id)
			}
		}
	}
	writeSettingsJSON(w, http.StatusOK, map[string]any{"org_ids": ids})
}
