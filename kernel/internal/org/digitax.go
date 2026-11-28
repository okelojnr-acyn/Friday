package org

// DigiTax (https://ke.docs.digitax.tech), a KRA-approved eTIMS
// integrator: one API key per business, sent as X-API-Key. Saving a key
// asks DigiTax which business it belongs to (GET /etims-info), which is
// also the check that the key works. The apps do the filing
// (friday_common/etims/digitax.py); the kernel only holds the key.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/sealed"
)

// DigitaxURL is DigiTax's Kenya API (the same host for TEST and LIVE
// keys); tests point it at a fake.
var DigitaxURL = "https://api.digitax.tech/ke/v2"

type DigitaxInfo struct {
	BusinessID string `json:"business_id"`
	TaxPIN     string `json:"tax_pin"`
	BranchName string `json:"branch_office_name"`
}

// DigitaxEtimsInfo: the business and branch a key belongs to. The error
// is a sentence for the owner, never the key.
func DigitaxEtimsInfo(ctx context.Context, key string) (DigitaxInfo, error) {
	var info DigitaxInfo
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, DigitaxURL+"/etims-info", nil)
	if err != nil {
		return info, err
	}
	req.Header.Set("X-API-Key", key)
	req.Header.Set("Accept", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return info, errors.New("could not reach DigiTax to check the key; try again")
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return info, errors.New("DigiTax didn't accept this API key; copy it again from the DigiTax Dashboard (Integrations)")
	case resp.StatusCode != http.StatusOK:
		return info, fmt.Errorf("DigiTax answered %d while checking the key; try again", resp.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&info); err != nil || info.BusinessID == "" {
		return info, errors.New("DigiTax's answer had no business id; try again")
	}
	return info, nil
}

// digitaxPINMismatch: "" when the key's business has the PIN Tax settings
// hold (or either is unknown), else what to tell the owner.
func digitaxPINMismatch(info DigitaxInfo, taxPIN string) string {
	if info.TaxPIN == "" || taxPIN == "" || strings.EqualFold(info.TaxPIN, taxPIN) {
		return ""
	}
	return fmt.Sprintf("this DigiTax key belongs to KRA PIN %s, but Tax settings say %s", info.TaxPIN, taxPIN)
}

// etimsChanges: what an edit changed, for the log (never a key's value).
func etimsChanges(before, after etimsView, cmc, key, secret bool) string {
	var out []string
	if before.Mode != after.Mode {
		out = append(out, "mode "+after.Mode)
	}
	if before.Enabled != after.Enabled {
		out = append(out, fmt.Sprintf("automatic sending %v", after.Enabled))
	}
	if cmc {
		out = append(out, "CMC key changed")
	}
	if key {
		out = append(out, "DigiTax key replaced (business "+after.DigitaxBusinessID+")")
	}
	if secret {
		out = append(out, "DigiTax webhook secret replaced")
	}
	return strings.Join(out, "; ")
}

func logEtims(ctx context.Context, tx pgx.Tx, orgID, actor, change string) error {
	_, err := tx.Exec(ctx, `INSERT INTO core.org_etims_log (org_id, actor, change) VALUES ($1, $2, $3)`, orgID, actor, change)
	return err
}

// SetDigitaxManaged: Friday Host staff set DigiTax up for a business
// (`kernel etims-digitax`). Same fields as an owner pastes, marked
// managed_by=platform so the business sees "Managed by Friday Host" and
// cannot change them; logged with the staff member's name.
func SetDigitaxManaged(ctx context.Context, pool *pgxpool.Pool, box *sealed.Box, orgID, key, secret, staff string, automation bool) (DigitaxInfo, error) {
	if key == "" || !strings.HasPrefix(secret, "whsec_") {
		return DigitaxInfo{}, errors.New("need the DigiTax API key and its webhook secret (whsec_...)")
	}
	info, err := DigitaxEtimsInfo(ctx, key)
	if err != nil {
		return info, err
	}
	var raw []byte
	if err := pool.QueryRow(ctx, `SELECT tax_profile FROM core.orgs WHERE id::text = $1`, orgID).Scan(&raw); err != nil {
		return info, fmt.Errorf("no organisation %s", orgID)
	}
	tax := DefaultTaxProfile()
	json.Unmarshal(raw, &tax)
	if msg := digitaxPINMismatch(info, tax.TaxPIN); msg != "" {
		return info, errors.New(msg)
	}
	sealedKey, err := box.SealText(key)
	if err != nil {
		return info, err
	}
	sealedSecret, err := box.SealText(secret)
	if err != nil {
		return info, err
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		return info, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		INSERT INTO core.org_etims (org_id, enabled, mode, digitax_api_key, digitax_webhook_secret, digitax_business_id, managed_by, updated_at)
		VALUES ($1, $2, 'digitax', $3, $4, $5, 'platform', now())
		ON CONFLICT (org_id) DO UPDATE SET enabled = $2, mode = 'digitax', digitax_api_key = $3,
		       digitax_webhook_secret = $4, digitax_business_id = $5, managed_by = 'platform', updated_at = now()`,
		orgID, automation && tax.TaxPIN != "", sealedKey, sealedSecret, info.BusinessID); err != nil {
		return info, err
	}
	if err := logEtims(ctx, tx, orgID, "Friday Host: "+staff, "DigiTax set up by Friday Host (business "+info.BusinessID+")"); err != nil {
		return info, err
	}
	return info, tx.Commit(ctx)
}

// ReleaseDigitax hands eTIMS back to the business: the key is removed,
// sending stops, and the owner manages it from Business settings again.
func ReleaseDigitax(ctx context.Context, pool *pgxpool.Pool, orgID, staff string) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `
		UPDATE core.org_etims SET enabled = false, digitax_api_key = '', digitax_webhook_secret = '',
		       digitax_business_id = '', managed_by = 'business', updated_at = now()
		WHERE org_id::text = $1`, orgID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("no eTIMS settings for %s", orgID)
	}
	if err := logEtims(ctx, tx, orgID, "Friday Host: "+staff, "DigiTax handed back to the business (key removed)"); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
