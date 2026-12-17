package integrations

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// The OAuth state accepts only HS256, like session tokens.
func TestVerifyStatePinsHS256(t *testing.T) {
	h := &Handlers{JWTSecret: "test-secret"}
	good, err := h.signState("o1", "google")
	if err != nil {
		t.Fatal(err)
	}
	if org, err := h.verifyState(good, "google"); err != nil || org != "o1" {
		t.Fatalf("HS256 state refused: %v", err)
	}
	claims := oauthStateClaims{OrgID: "o1", Provider: "google", RegisteredClaims: jwt.RegisteredClaims{ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))}}
	hs384, _ := jwt.NewWithClaims(jwt.SigningMethodHS384, claims).SignedString([]byte("test-secret"))
	if _, err := h.verifyState(hs384, "google"); err == nil {
		t.Error("HS384 state accepted")
	}
}
