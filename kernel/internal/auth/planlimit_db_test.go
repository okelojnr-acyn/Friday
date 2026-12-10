package auth

// Friday Cloud's caps (`kernel limits`): invites and joins are refused past
// the staff cap with 403 plan_limit; an org with no caps behaves as before.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
	"time"
)

func TestPlanLimitStaff(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)
	h.Issuer = NewIssuer("test-secret-test-secret-test-secret", time.Hour)
	h.WebURL = "https://friday.example"
	ctx := context.Background()
	capped, free := newOrg(t, pool), newOrg(t, pool)
	var owners []*Claims
	for _, org := range []string{capped, free} {
		email := "o-" + randHex(4) + "@example.com"
		id, err := h.joinOrg(ctx, email, "Owner", org, "owner")
		if err != nil {
			t.Fatal(err)
		}
		owners = append(owners, claimsFor(id, org, email))
	}
	setStaff := func(n int) {
		t.Helper()
		if _, err := pool.Exec(ctx, `UPDATE core.orgs SET max_stores = 1, max_staff = $2 WHERE id::text = $1`, capped, n); err != nil {
			t.Fatal(err)
		}
	}
	setStaff(2)
	email := func() string { return randHex(4) + "@example.com" }
	invite := func(c *Claims, to string) (code int, msg, token string) {
		w := doJSON(t, h.CreateInvite, http.MethodPost, "/orgs/invites", c, nil, map[string]any{"email": to, "role": "member"}, nil)
		var v struct{ Link, Error, Code string }
		json.Unmarshal(w.Body.Bytes(), &v)
		if u, err := url.Parse(v.Link); err == nil {
			token = u.Query().Get("invite")
		}
		return w.Code, v.Error + "|" + v.Code, token
	}
	accept := func(token string) (int, string) {
		w := doJSON(t, h.AcceptInviteLink, http.MethodPost, "/invites/x/accept", nil, nil, map[string]string{}, map[string]string{"token": token})
		var v struct{ Error, Code string }
		json.Unmarshal(w.Body.Bytes(), &v)
		return w.Code, v.Error + "|" + v.Code
	}
	refused := PlanLimitMessage + "|plan_limit"

	// The owner and one open invite fill both places: a second person is
	// refused, the same person can be invited again.
	a, b := email(), email()
	code, _, tokenA := invite(owners[0], a)
	if code != http.StatusCreated {
		t.Fatalf("first invite: %d", code)
	}
	if code, msg, _ := invite(owners[0], b); code != http.StatusForbidden || msg != refused {
		t.Fatalf("invite past the cap: %d %q", code, msg)
	}
	if code, _, tokenA = invite(owners[0], a); code != http.StatusCreated {
		t.Fatalf("invite the same person again: %d", code)
	}
	if code, msg := accept(tokenA); code != http.StatusCreated {
		t.Fatalf("accept with a place left: %d %q", code, msg)
	}
	// Full now: no new invite, no join.
	if code, msg, _ := invite(owners[0], b); code != http.StatusForbidden || msg != refused {
		t.Fatalf("invite when full: %d %q", code, msg)
	}
	if _, err := h.joinOrg(ctx, email(), "C", capped, "member"); err != ErrPlanLimit {
		t.Fatalf("join when full: %v", err)
	}
	// An invite sent before the cap shrank cannot be accepted past it, and
	// stays open.
	setStaff(3)
	code, _, tokenE := invite(owners[0], email())
	if code != http.StatusCreated {
		t.Fatalf("invite with a place left: %d", code)
	}
	setStaff(2)
	if code, msg := accept(tokenE); code != http.StatusForbidden || msg != refused {
		t.Fatalf("accept past the cap: %d %q", code, msg)
	}
	var open bool
	pool.QueryRow(ctx, `SELECT accepted_at IS NULL FROM core.invites WHERE token_hash = $1`, inviteTokenHash(tokenE)).Scan(&open)
	if !open {
		t.Fatal("a refused accept used up the invite")
	}
	if l, err := OrgLimits(ctx, pool, capped); err != nil || l != (Limits{MaxStores: 1, MaxStaff: 2, Stores: 1, Staff: 3}) {
		t.Fatalf("limits: %+v %v", l, err)
	}

	// No caps (an own server, or the platform): nothing changes.
	for i := 0; i < 4; i++ {
		if code, _, _ := invite(owners[1], email()); code != http.StatusCreated {
			t.Fatalf("uncapped invite %d: %d", i, code)
		}
	}
	if full, err := StaffFull(ctx, pool, free, true, ""); err != nil || full {
		t.Fatalf("uncapped org full: %v %v", full, err)
	}
	if full, err := StoresFull(ctx, pool, free, ""); err != nil || full {
		t.Fatalf("uncapped org stores full: %v %v", full, err)
	}
}
