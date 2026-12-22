package auth

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// On an install Friday Host runs (SELF_SIGNUP=0) nobody can make a business
// through the public sign-up; it's refused before the database is touched.
func TestRegisterRefusedWhenSelfSignupOff(t *testing.T) {
	t.Setenv("SELF_SIGNUP", "0")
	h := &Handlers{} // no pool: reaching the database would panic
	rec := httptest.NewRecorder()
	h.Register(rec, httptest.NewRequest(http.MethodPost, "/auth/register", strings.NewReader(`{"org_name":"Shop","email":"a@b.co"}`)))
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "fridayhost.dev/signup") {
		t.Fatalf("got %d %s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	h.completeSignup(rec, httptest.NewRequest(http.MethodPost, "/auth/otp/verify", nil), "a@b.co", "Shop", "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("completeSignup: got %d", rec.Code)
	}
}
