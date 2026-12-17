package auth

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// Verify accepts only HS256: another algorithm with the same key (or none) is refused.
func TestVerifyPinsHS256(t *testing.T) {
	iss := NewIssuer("test-secret", time.Hour)
	good, err := iss.Issue("u1", "o1", "owner", "a@b.c")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := iss.Verify(good); err != nil {
		t.Fatalf("HS256 token refused: %v", err)
	}
	claims := Claims{RegisteredClaims: jwt.RegisteredClaims{Subject: "u1", ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))}}
	hs384, _ := jwt.NewWithClaims(jwt.SigningMethodHS384, claims).SignedString([]byte("test-secret"))
	none, _ := jwt.NewWithClaims(jwt.SigningMethodNone, claims).SignedString(jwt.UnsafeAllowNoneSignatureType)
	for name, tok := range map[string]string{"HS384": hs384, "none": none} {
		if _, err := iss.Verify(tok); err == nil {
			t.Errorf("%s token accepted", name)
		}
	}
}
