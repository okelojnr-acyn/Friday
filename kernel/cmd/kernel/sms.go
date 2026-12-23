package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/acyn-innovation/friday/kernel/internal/registry"
)

// smsVia texts through Invoicing's /internal/sign-in-code (the business's
// own SMS connection, its daily cap and log); nil when Invoicing isn't
// registered on this Friday.
func smsVia(apps []registry.App, token string) func(ctx context.Context, orgID, phone, text string) (bool, error) {
	base := ""
	for _, a := range apps {
		if a.Name == "invoicing" {
			base = strings.TrimRight(a.BaseURL, "/")
		}
	}
	if base == "" {
		return nil
	}
	client := &http.Client{Timeout: 15 * time.Second}
	return func(ctx context.Context, orgID, phone, text string) (bool, error) {
		body, _ := json.Marshal(map[string]string{"org_id": orgID, "phone": phone, "text": text})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/internal/sign-in-code", bytes.NewReader(body))
		if err != nil {
			return false, err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := client.Do(req)
		if err != nil {
			return false, err
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusNotFound {
			return false, nil // an Invoicing from before this route
		}
		var out struct {
			SMS string `json:"sms"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil || resp.StatusCode >= 300 {
			return false, fmt.Errorf("invoicing sign-in-code: %s", resp.Status)
		}
		return out.SMS == "sent", nil
	}
}
