package org

// KRA eTIMS OSCU device initialisation (OSCU Specification v2.0, 3.3.1:
// /selectInitOsdcInfo). The kernel makes this one call itself so the CMC
// key KRA returns goes straight into the sealed column and never passes
// through a browser or an app. Every other OSCU call is made by the apps
// (friday_common/etims/client.py).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/acyn-innovation/friday/kernel/internal/sealed"
)

// OSCUServers are KRA's OSCU addresses (spec 1.2); tests point them at a fake.
var OSCUServers = map[string]string{
	"sandbox":    "https://etims-api-sbx.kra.go.ke/etims-api",
	"production": "https://etims-api.kra.go.ke/etims-api",
}

// OSCUDevice is what KRA confirms at initialisation.
type OSCUDevice struct {
	TIN          string
	TaxpayerName string
	BranchID     string
	BranchName   string
	DeviceID     string
	SDCID        string
	MRCNo        string
	CMCKey       string
}

// OSCUInitialize asks KRA (or a VSCU at base) to initialise the device with
// this serial. Errors are sentences for the owner and never hold the key.
func OSCUInitialize(ctx context.Context, base, tin, branchID, serial string) (OSCUDevice, error) {
	var dev OSCUDevice
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	body, _ := json.Marshal(map[string]string{"tin": tin, "bhfId": branchID, "dvcSrlNo": serial})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(base, "/")+"/selectInitOsdcInfo", bytes.NewReader(body))
	if err != nil {
		return dev, errors.New("the eTIMS address is not valid")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("tin", tin)
	req.Header.Set("bhfId", branchID)
	req.Header.Set("cmcKey", "")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return dev, errors.New("could not reach KRA's eTIMS to initialise the device; try again")
	}
	defer resp.Body.Close()
	var out struct {
		ResultCd  string `json:"resultCd"`
		ResultMsg string `json:"resultMsg"`
		Data      struct {
			Info struct {
				TIN          string `json:"tin"`
				TaxpayerName string `json:"taxprNm"`
				BranchID     string `json:"bhfId"`
				BranchName   string `json:"bhfNm"`
				DeviceID     string `json:"dvcId"`
				SDCID        string `json:"sdcId"`
				SDICID       string `json:"sdicId"` // the spec's table spells it so; its sample says sdcId
				MRCNo        string `json:"mrcNo"`
				CMCKey       string `json:"cmcKey"`
			} `json:"info"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&out); err != nil {
		return dev, fmt.Errorf("KRA's eTIMS answered %d without a readable reply; try again", resp.StatusCode)
	}
	if out.ResultCd != "000" {
		msg := strings.TrimSpace(out.ResultMsg)
		if msg == "" {
			msg = "no reason given"
		}
		return dev, fmt.Errorf("KRA refused the device (%s): %s", out.ResultCd, msg)
	}
	i := out.Data.Info
	if i.CMCKey == "" {
		return dev, errors.New("KRA's answer had no communication key; try again or ask KRA to check the device")
	}
	sdc := i.SDCID
	if sdc == "" {
		sdc = i.SDICID
	}
	return OSCUDevice{TIN: i.TIN, TaxpayerName: i.TaxpayerName, BranchID: i.BranchID, BranchName: i.BranchName,
		DeviceID: i.DeviceID, SDCID: sdc, MRCNo: i.MRCNo, CMCKey: i.CMCKey}, nil
}

// Initialize (POST /orgs/etims/initialize, owners and admins): initialises
// the saved device with KRA, checks KRA's answer is for this business and
// branch, and stores the sealed CMC key and the device details.
func (e *Etims) Initialize(w http.ResponseWriter, r *http.Request) {
	claims, ok := etimsCaller(w, r)
	if !ok {
		return
	}
	orgID := claims.OrgID
	bad := func(msg string) {
		writeSettingsJSON(w, http.StatusBadRequest, map[string]string{"error": msg})
	}
	cur, err := e.load(r, orgID)
	if err != nil {
		writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read the eTIMS settings"})
		return
	}
	switch {
	case cur.ManagedBy != "business":
		writeSettingsJSON(w, http.StatusForbidden, map[string]string{"error": "Friday Host manages eTIMS for this business; ask Friday Host support to change it"})
		return
	case cur.Mode != "oscu" && cur.Mode != "vscu":
		bad("device initialisation is for OSCU and VSCU; DigiTax needs none")
		return
	case cur.TaxPIN == "":
		bad("add the business's KRA PIN under Tax first")
		return
	case cur.DeviceSerial == "":
		bad("save the device serial number KRA approved first")
		return
	case cur.Mode == "vscu" && cur.VSCUURL == "":
		bad("VSCU needs the address of the VSCU on your network")
		return
	}
	base := OSCUServers[cur.Environment]
	if cur.Mode == "vscu" {
		base = cur.VSCUURL
	}
	dev, err := OSCUInitialize(r.Context(), base, cur.TaxPIN, cur.BranchID, cur.DeviceSerial)
	if err != nil {
		bad(err.Error())
		return
	}
	if dev.TIN != "" && !strings.EqualFold(dev.TIN, cur.TaxPIN) {
		bad(fmt.Sprintf("KRA says this device belongs to KRA PIN %s, but Tax settings say %s", dev.TIN, cur.TaxPIN))
		return
	}
	if dev.BranchID != "" && dev.BranchID != cur.BranchID {
		bad(fmt.Sprintf("KRA says this device is for branch %s, but the settings say %s", dev.BranchID, cur.BranchID))
		return
	}
	key, err := e.Box.SealText(dev.CMCKey)
	failed := func() {
		writeSettingsJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not save the device"})
	}
	if err != nil {
		failed()
		return
	}
	// Sealed goes to cmc_key_sealed, plain (no FRIDAY_SECRETS_KEY) to cmc_key, as Put does.
	plain, sealedKey := key, ""
	if sealed.IsSealed([]byte(key)) {
		plain, sealedKey = "", key
	}
	tx, err := e.Pool.Begin(r.Context())
	if err != nil {
		failed()
		return
	}
	defer tx.Rollback(r.Context())
	if _, err := tx.Exec(r.Context(), `
		UPDATE core.org_etims SET cmc_key = $2, cmc_key_sealed = $3, device_sdc_id = $4, device_mrc_no = $5,
		       device_id = $6, kra_taxpayer_name = $7, kra_branch_name = $8, device_initialized_at = now(), updated_at = now()
		WHERE org_id = $1`, orgID, plain, sealedKey, dev.SDCID, dev.MRCNo, dev.DeviceID, dev.TaxpayerName, dev.BranchName); err != nil {
		failed()
		return
	}
	if err := logEtims(r.Context(), tx, orgID, claims.Email,
		fmt.Sprintf("device initialised with KRA (%s, branch %s, SDC %s); CMC key replaced", cur.Environment, cur.BranchID, dev.SDCID)); err != nil {
		failed()
		return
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
