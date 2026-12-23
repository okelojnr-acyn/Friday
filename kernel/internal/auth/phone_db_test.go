package auth

import (
	"context"
	"encoding/json"
	"regexp"
	"testing"
	"time"
)

func TestE164(t *testing.T) {
	for raw, want := range map[string]string{
		"0712 345 678":     "+254712345678",
		"+254 712-345-678": "+254712345678",
		"254712345678":     "+254712345678",
		"00254712345678":   "+254712345678",
		"712345678":        "+254712345678",
		"0110 123 456":     "+254110123456",
		"020 1234567":      "", // a Nairobi landline: no SMS
		"07123":            "",
		"07l2345678":       "",
		"+255 754 123 456": "+255754123456",
	} {
		if got := E164(raw, ""); got != want {
			t.Errorf("E164(%q) = %q, want %q", raw, got, want)
		}
	}
}

type textLog struct{ to, text, org []string }

func (l *textLog) code(t *testing.T) string {
	t.Helper()
	if len(l.text) == 0 {
		t.Fatal("nothing was texted")
	}
	return regexp.MustCompile(`\d{6}`).FindString(l.text[len(l.text)-1])
}

func TestSmsSignIn(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)
	h.Issuer = NewIssuer("test-secret-test-secret-test-secret", time.Hour)
	h.Otp = &OtpStore{Pool: pool}
	ctx := context.Background()
	orgID := newOrg(t, pool)
	sent := &textLog{}
	smsOn := true
	h.SMS = func(_ context.Context, org, phone, text string) (bool, error) {
		if !smsOn {
			return false, nil
		}
		sent.to, sent.text, sent.org = append(sent.to, phone), append(sent.text, text), append(sent.org, org)
		return true, nil
	}
	ownerEmail := "owner-" + randHex(4) + "@example.com"
	ownerID, _ := h.joinOrg(ctx, ownerEmail, "Owner", orgID, "owner")
	owner := claimsFor(ownerID, orgID, ownerEmail)
	otherEmail := "m-" + randHex(4) + "@example.com"
	otherID, _ := h.joinOrg(ctx, otherEmail, "Member", orgID, "member")
	phone := "07" + randDigits(8)
	want := E164(phone, "")

	// Adding a phone needs its code back; a wrong code saves nothing.
	if w := doJSON(t, h.PhoneStart, "POST", "/auth/phone", owner, nil, map[string]string{"phone": phone}, nil); w.Code != 202 {
		t.Fatalf("start: %d %s", w.Code, w.Body)
	}
	if sent.to[0] != want || sent.org[0] != orgID {
		t.Fatalf("texted %v via %v", sent.to, sent.org)
	}
	if w := doJSON(t, h.PhoneConfirm, "POST", "/auth/phone/confirm", owner, nil, map[string]string{"phone": phone, "code": "000000"}, nil); w.Code != 401 {
		t.Fatalf("wrong code: %d", w.Code)
	}
	if w := doJSON(t, h.PhoneConfirm, "POST", "/auth/phone/confirm", owner, nil, map[string]string{"phone": phone, "code": sent.code(t)}, nil); w.Code != 200 {
		t.Fatalf("confirm: %d %s", w.Code, w.Body)
	}

	// An owner can't point another person's account at a number.
	if w := doJSON(t, h.PhoneStart, "POST", "/auth/phone", owner, nil, map[string]string{"phone": "0722" + randDigits(6), "user_id": otherID}, nil); w.Code != 403 {
		t.Fatalf("owner set a member's phone: %d", w.Code)
	}
	// The same number can't go on a second account.
	other := &Claims{OrgID: orgID, Role: "member", Email: otherEmail}
	other.Subject = otherID
	if w := doJSON(t, h.PhoneStart, "POST", "/auth/phone", other, nil, map[string]string{"phone": phone}, nil); w.Code != 409 {
		t.Fatalf("number on two accounts: %d", w.Code)
	}

	// Sign in by phone: the code comes by SMS and signs in as the owner.
	ask := func(p string) {
		if w := doJSON(t, h.OtpRequest, "POST", "/auth/otp/request", nil, nil, map[string]string{"phone": p}, nil); w.Code != 202 {
			t.Fatalf("request: %d", w.Code)
		}
	}
	n := len(sent.text)
	ask("+254 " + phone[1:])
	if len(sent.text) != n+1 || sent.to[n] != want {
		t.Fatalf("no login text: %v", sent.to)
	}
	w := doJSON(t, h.OtpVerify, "POST", "/auth/otp/verify", nil, nil, map[string]string{"phone": phone, "code": sent.code(t)}, nil)
	if w.Code != 200 {
		t.Fatalf("verify: %d %s", w.Code, w.Body)
	}
	var signed authResponse
	json.Unmarshal(w.Body.Bytes(), &signed)
	if signed.Email != ownerEmail {
		t.Fatalf("signed in as %q", signed.Email)
	}
	// An unknown number answers the same and texts nobody.
	n = len(sent.text)
	ask("0799" + randDigits(6))
	if len(sent.text) != n {
		t.Fatal("texted an unknown number")
	}
	// At most smsPerPhoneHour codes an hour (the 60 s cooldown aside).
	pool.Exec(ctx, `UPDATE core.otp_codes SET created_at = created_at - interval '2 minutes' WHERE email = $1`, ownerEmail)
	for i := 0; i < smsPerPhoneHour+1; i++ {
		ask(phone)
		pool.Exec(ctx, `UPDATE core.otp_codes SET created_at = created_at - interval '2 minutes' WHERE email = $1`, ownerEmail)
	}
	var lastHour int
	pool.QueryRow(ctx, `SELECT count(*) FROM core.otp_codes WHERE email = $1 AND payload->>'via' = 'sms' AND created_at > now() - interval '1 hour'`, ownerEmail).Scan(&lastHour)
	if lastHour > smsPerPhoneHour {
		t.Fatalf("%d SMS codes in an hour", lastHour)
	}
	// SMS off for the business: nothing sent, still the same answer.
	smsOn = false
	pool.Exec(ctx, `DELETE FROM core.otp_codes WHERE email = $1`, ownerEmail)
	n = len(sent.text)
	ask(phone)
	if len(sent.text) != n {
		t.Fatal("texted with SMS off")
	}
}

// A manager sets a phone only on a till-only cashier they added.
func TestTillCashierPhone(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)
	h.Otp = &OtpStore{Pool: pool}
	ctx := context.Background()
	orgID := newOrg(t, pool)
	sent := &textLog{}
	h.SMS = func(_ context.Context, org, phone, text string) (bool, error) {
		sent.to, sent.text = append(sent.to, phone), append(sent.text, text)
		return true, nil
	}
	ownerEmail := "owner-" + randHex(4) + "@example.com"
	ownerID, _ := h.joinOrg(ctx, ownerEmail, "Owner", orgID, "owner")
	owner := claimsFor(ownerID, orgID, ownerEmail)
	w := doJSON(t, h.AddPosCashier, "POST", "/pos/cashiers", owner, nil, map[string]string{"full_name": "Wanjiru", "pin": "582914"}, nil)
	var made struct {
		UserID string `json:"user_id"`
	}
	json.Unmarshal(w.Body.Bytes(), &made)
	phone := "0711" + randDigits(6)
	if w := doJSON(t, h.PhoneStart, "POST", "/auth/phone", owner, nil, map[string]string{"phone": phone, "user_id": made.UserID}, nil); w.Code != 202 {
		t.Fatalf("start: %d %s", w.Code, w.Body)
	}
	if w := doJSON(t, h.PhoneConfirm, "POST", "/auth/phone/confirm", owner, nil, map[string]string{"phone": phone, "code": sent.code(t), "user_id": made.UserID}, nil); w.Code != 200 {
		t.Fatalf("confirm: %d %s", w.Code, w.Body)
	}
	var saved string
	pool.QueryRow(ctx, `SELECT phone FROM core.users WHERE id::text = $1`, made.UserID).Scan(&saved)
	if saved != E164(phone, "") {
		t.Fatalf("saved %q", saved)
	}
}

// randDigits: n random digits, so parallel test runs don't share a phone.
func randDigits(n int) string {
	b := []byte(randHex(n))
	for i := range b {
		b[i] = '0' + b[i]%10
	}
	return string(b[:n])
}
