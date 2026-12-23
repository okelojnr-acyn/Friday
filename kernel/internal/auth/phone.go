package auth

// Sign-in codes by SMS (owner 2026-12-24: "if SMS is enabled why not SMS
// either way"). A phone is saved on an account only after a code texted to
// it is typed back, so nobody can point someone else's account at their own
// number and sign in as them. The login code is the account's ordinary login
// code (kept under its email, same cooldown, daily caps and 5 tries); only
// the delivery differs: a text through a business's own SMS connection
// (Africa's Talking, Talk Sasa or Friday Host SMS), which pays for it, so:
//   - at most smsPerPhoneHour codes a phone an hour;
//   - at most smsPerOrgDay sign-in texts a business a day (and Invoicing's
//     own daily SMS cap on top);
//   - numbers that don't parse never cost a text.

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	smsPerPhoneHour = 3
	smsPerOrgDay    = 20
)

var kenyaMobile = regexp.MustCompile(`^254[17][0-9]{8}$`)

// E164 is "+254712345678" from 0712 345 678, 254712..., +254..., 00254...
// or 712345678; "" when it isn't a phone number. The same rules as
// friday_common/phone.py's e164, which Invoicing sends with. country is a
// calling code without "+"; Kenya's when empty.
func E164(raw, country string) string {
	if country == "" {
		country = "254"
	}
	s := strings.NewReplacer(" ", "", "(", "", ")", "", ".", "", "-", "", "\t", "").Replace(strings.TrimSpace(raw))
	if strings.HasPrefix(s, "00") {
		s = "+" + s[2:]
	}
	var d string
	switch {
	case strings.HasPrefix(s, "+"):
		d = s[1:]
	case strings.HasPrefix(s, "0"):
		d = country + s[1:]
	case strings.HasPrefix(s, country):
		d = s
	default:
		d = country + s
	}
	if len(d) < 10 || len(d) > 15 || strings.Trim(d, "0123456789") != "" {
		return ""
	}
	if strings.HasPrefix(d, "254") && !kenyaMobile.MatchString(d) {
		return ""
	}
	return "+" + d
}

func emailForPhone(ctx context.Context, pool *pgxpool.Pool, raw string) (string, bool) {
	phone := E164(raw, "")
	if phone == "" {
		return "", false
	}
	var email string
	err := pool.QueryRow(ctx, `SELECT email FROM core.users WHERE phone = $1`, phone).Scan(&email)
	return email, err == nil
}

// smsLoginCode texts a login code to the account that saved this phone,
// through the first of its businesses (oldest membership first) whose SMS
// works and which is under smsPerOrgDay. Says nothing back: the caller
// answers the same whether or not anything was sent.
func (h *Handlers) smsLoginCode(ctx context.Context, raw string) {
	phone := E164(raw, "")
	if phone == "" || h.SMS == nil {
		return
	}
	email, ok := emailForPhone(ctx, h.Pool, phone)
	if !ok {
		return
	}
	var lastHour int
	h.Pool.QueryRow(ctx, `SELECT count(*) FROM core.otp_codes WHERE email = $1 AND payload->>'via' = 'sms'
		AND created_at > now() - interval '1 hour'`, email).Scan(&lastHour)
	if lastHour >= smsPerPhoneHour {
		return
	}
	rows, err := h.Pool.Query(ctx, `SELECT m.org_id::text FROM core.memberships m JOIN core.users u ON u.id = m.user_id
		WHERE u.email = $1 ORDER BY m.created_at LIMIT 5`, email)
	if err != nil {
		return
	}
	orgs, _ := pgx.CollectRows(rows, pgx.RowTo[string])
	var code string
	for _, org := range orgs {
		var today int
		h.Pool.QueryRow(ctx, `SELECT count(*) FROM core.otp_codes WHERE payload->>'via' = 'sms' AND payload->>'org' = $1
			AND created_at > now() - interval '24 hours'`, org).Scan(&today)
		if today >= smsPerOrgDay {
			continue
		}
		if code == "" {
			if code, err = h.Otp.Request(ctx, email, "login", map[string]any{"via": "sms", "org": org}); err != nil {
				return // cooldown or the daily cap: no text
			}
		}
		sent, err := h.SMS(ctx, org, phone, "Your Friday sign-in code is "+code+". It works for 10 minutes. Never share it.")
		if err != nil {
			log.Printf("sms login code via %s: %v", org, err)
		}
		if sent {
			h.Pool.Exec(ctx, `UPDATE core.otp_codes SET payload = payload || jsonb_build_object('org', $2::text)
				WHERE id = (SELECT id FROM core.otp_codes WHERE email = $1 AND purpose = 'login' ORDER BY created_at DESC LIMIT 1)`, email, org)
			return
		}
	}
}

type phoneBody struct {
	Phone string `json:"phone"`
	Code  string `json:"code"`
	// A manager setting a till-only cashier's phone (AddPosCashier's
	// accounts only); empty: the signed-in person's own phone.
	UserID string `json:"user_id"`
}

// phoneTarget is whose phone this is and the email its codes are kept
// under; it has already answered when ok is false.
func (h *Handlers) phoneTarget(w http.ResponseWriter, r *http.Request, userID string) (c *Claims, email string, ok bool) {
	c, ok = FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "missing or invalid token")
		return nil, "", false
	}
	if c.Via != "" {
		writeError(w, http.StatusForbidden, "sign in with your fingerprint or an email code to change a phone")
		return nil, "", false
	}
	if userID == "" || userID == c.Subject {
		err := h.Pool.QueryRow(r.Context(), `SELECT email FROM core.users WHERE id::text = $1`, c.Subject).Scan(&email)
		return c, email, err == nil
	}
	if c.Role != "owner" && c.Role != "admin" {
		writeError(w, http.StatusForbidden, "only an owner or admin sets a cashier's phone")
		return nil, "", false
	}
	err := h.Pool.QueryRow(r.Context(), `SELECT u.email FROM core.users u JOIN core.memberships m ON m.user_id = u.id
		WHERE u.id::text = $1 AND m.org_id = $2`, userID, c.OrgID).Scan(&email)
	if err != nil || !IsTillOnly(email) {
		// Anyone else's phone is theirs to add, signed in as themselves.
		writeError(w, http.StatusForbidden, "people add their own phone; you can set it only for till cashiers you added")
		return nil, "", false
	}
	return c, email, true
}

// PhoneStart (POST /auth/phone {"phone", "user_id"?}): texts a code to the
// phone, through this business's SMS, to prove it's theirs.
func (h *Handlers) PhoneStart(w http.ResponseWriter, r *http.Request) {
	var req phoneBody
	json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req)
	c, email, ok := h.phoneTarget(w, r, req.UserID)
	if !ok {
		return
	}
	phone := E164(req.Phone, "")
	if phone == "" {
		writeError(w, http.StatusBadRequest, "that doesn't look like a mobile number; type it like 0712 345 678")
		return
	}
	ctx := r.Context()
	var taken bool
	h.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM core.users WHERE phone = $1 AND lower(email) <> lower($2))`, phone, email).Scan(&taken)
	if taken {
		writeError(w, http.StatusConflict, "that number is already on another account")
		return
	}
	if h.SMS == nil {
		writeError(w, http.StatusServiceUnavailable, "SMS isn't available on this Friday")
		return
	}
	code, err := h.Otp.Request(ctx, email, "phone:"+phone, map[string]any{"via": "sms", "org": c.OrgID})
	if err != nil {
		writeError(w, http.StatusTooManyRequests, err.Error())
		return
	}
	sent, err := h.SMS(ctx, c.OrgID, phone, "Your Friday code to add this phone is "+code+". It works for 10 minutes.")
	if err != nil || !sent {
		writeError(w, http.StatusBadGateway, "couldn't text that number: connect SMS in Apps & integrations, or check today's SMS limit")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"phone": phone})
}

// PhoneConfirm (POST /auth/phone/confirm {"phone", "code", "user_id"?}):
// saves the phone once its code is right.
func (h *Handlers) PhoneConfirm(w http.ResponseWriter, r *http.Request) {
	var req phoneBody
	json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req)
	_, email, ok := h.phoneTarget(w, r, req.UserID)
	if !ok {
		return
	}
	phone := E164(req.Phone, "")
	if phone == "" {
		writeError(w, http.StatusBadRequest, "that doesn't look like a mobile number")
		return
	}
	ctx := r.Context()
	if _, err := h.Otp.Verify(ctx, email, "phone:"+phone, req.Code); err != nil {
		if errors.Is(err, errOtpLocked) {
			writeError(w, http.StatusTooManyRequests, err.Error())
			return
		}
		writeError(w, http.StatusUnauthorized, "wrong or expired code")
		return
	}
	if _, err := h.Pool.Exec(ctx, `UPDATE core.users SET phone = $2 WHERE lower(email) = lower($1)`, email, phone); err != nil {
		writeError(w, http.StatusConflict, "that number is already on another account")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"phone": phone})
}

// PhoneRemove (DELETE /auth/phone): takes the signed-in person's phone off.
func (h *Handlers) PhoneRemove(w http.ResponseWriter, r *http.Request) {
	c, _, ok := h.phoneTarget(w, r, "")
	if !ok {
		return
	}
	h.Pool.Exec(r.Context(), `UPDATE core.users SET phone = '' WHERE id::text = $1`, c.Subject)
	w.WriteHeader(http.StatusNoContent)
}

// MyPhone (GET /auth/phone): the signed-in person's saved phone, "" for none.
func (h *Handlers) MyPhone(w http.ResponseWriter, r *http.Request) {
	c, ok := FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "missing or invalid token")
		return
	}
	var phone string
	h.Pool.QueryRow(r.Context(), `SELECT phone FROM core.users WHERE id::text = $1`, c.Subject).Scan(&phone)
	writeJSON(w, http.StatusOK, map[string]string{"phone": phone})
}
