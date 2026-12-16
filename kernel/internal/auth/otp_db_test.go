package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func otpEmail() string { return "otp-" + randHex(5) + "@example.com" }

// putCode stores a code the way Request does, without the cooldown.
func putCode(t *testing.T, s *OtpStore, email, code string, attempts int, consumed bool) {
	t.Helper()
	consumedAt := "NULL"
	if consumed {
		consumedAt = "now()"
	}
	if _, err := s.Pool.Exec(context.Background(), `INSERT INTO core.otp_codes (email, purpose, code_hash, attempts, expires_at, consumed_at)
		VALUES ($1, 'login', $2, $3, now() + interval '10 minutes', `+consumedAt+`)`, email, hashOtp(email, code), attempts); err != nil {
		t.Fatal(err)
	}
}

func TestOtpRightCodeWorksOnce(t *testing.T) {
	s := &OtpStore{Pool: testPool(t)}
	email := otpEmail()
	putCode(t, s, email, "123456", 0, false)
	if _, err := s.Verify(context.Background(), email, "login", "123456"); err != nil {
		t.Fatalf("right code: %v", err)
	}
	if _, err := s.Verify(context.Background(), email, "login", "123456"); err == nil {
		t.Fatal("a used code signed in again")
	}
}

// Parallel guesses used to each read attempts=0 before any was counted.
func TestOtpParallelGuessesStopAtTheCap(t *testing.T) {
	s := &OtpStore{Pool: testPool(t)}
	email := otpEmail()
	putCode(t, s, email, "123456", 0, false)
	var wg sync.WaitGroup
	for i := 0; i < 15; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = s.Verify(context.Background(), email, "login", "000000")
		}()
	}
	wg.Wait()
	var attempts int
	_ = s.Pool.QueryRow(context.Background(), `SELECT attempts FROM core.otp_codes WHERE email = $1`, email).Scan(&attempts)
	if attempts > otpMaxAttempts {
		t.Fatalf("%d guesses counted on one code, cap is %d", attempts, otpMaxAttempts)
	}
	if _, err := s.Verify(context.Background(), email, "login", "123456"); err == nil {
		t.Fatal("the right code still worked after the cap")
	}
}

// Fresh codes no longer bring fresh guesses without end.
func TestOtpTwentyWrongCodesInADayLockTheEmail(t *testing.T) {
	s := &OtpStore{Pool: testPool(t)}
	email := otpEmail()
	for i := 0; i < 4; i++ {
		putCode(t, s, email, "111111", otpMaxAttempts, false) // 4 x 5 wrong
	}
	putCode(t, s, email, "123456", 0, false)
	if _, err := s.Verify(context.Background(), email, "login", "123456"); !errors.Is(err, errOtpLocked) {
		t.Fatalf("want locked, got %v", err)
	}

	// A used code's last try was right: 19 wrong + 1 right is not locked.
	other := otpEmail()
	for i := 0; i < 3; i++ {
		putCode(t, s, other, "111111", otpMaxAttempts, false)
	}
	putCode(t, s, other, "222222", otpMaxAttempts, true) // 4 wrong, then right
	putCode(t, s, other, "123456", 0, false)
	if _, err := s.Verify(context.Background(), other, "login", "123456"); err != nil {
		t.Fatalf("19 wrong codes should not lock: %v", err)
	}
}

func TestOtpTenCodesADayPerEmail(t *testing.T) {
	s := &OtpStore{Pool: testPool(t)}
	email := otpEmail()
	if _, err := s.Pool.Exec(context.Background(), `INSERT INTO core.otp_codes (email, purpose, code_hash, expires_at, created_at)
		SELECT $1, 'login', 'x', now(), now() - interval '2 minutes' FROM generate_series(1, $2)`, email, otpDailySendMax); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Request(context.Background(), email, "login", nil); err == nil {
		t.Fatal("an 11th code was sent the same day")
	}
}

// The locked message reaches the person, not "invalid or expired code".
func TestOtpVerifySaysWhenTheEmailIsLocked(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)
	h.Otp = &OtpStore{Pool: pool}
	email := otpEmail()
	if _, err := h.joinOrg(context.Background(), email, "Pat", newOrg(t, pool), "member"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 4; i++ {
		putCode(t, h.Otp, email, "111111", otpMaxAttempts, false)
	}
	putCode(t, h.Otp, email, "123456", 0, false)
	body, _ := json.Marshal(map[string]string{"email": email, "code": "123456"})
	rec := httptest.NewRecorder()
	h.OtpVerify(rec, httptest.NewRequest(http.MethodPost, "/auth/otp/verify", bytes.NewReader(body)))
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("want 429, got %d %s", rec.Code, rec.Body)
	}
}

// A passkey is the only factor: sign-in asks the authenticator to check
// the person, not just a tap.
func TestPasskeyLoginRequiresUserVerification(t *testing.T) {
	h := testHandlers(t, testPool(t))
	rec := httptest.NewRecorder()
	h.PasskeyLoginOptions(rec, httptest.NewRequest(http.MethodPost, "/auth/passkey/login-options", nil))
	var opts struct {
		PublicKey struct {
			UserVerification string `json:"userVerification"`
		} `json:"publicKey"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &opts)
	if opts.PublicKey.UserVerification != "required" {
		t.Fatalf("userVerification = %q, want required", opts.PublicKey.UserVerification)
	}
}
