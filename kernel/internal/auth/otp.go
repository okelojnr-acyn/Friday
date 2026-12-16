package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	otpTTL         = 10 * time.Minute
	otpCooldown    = 60 * time.Second
	otpMaxAttempts = 5
	// Per email, over any rolling 24 hours, across every purpose. A new
	// code every minute used to give 5 more guesses each time, about
	// 7,200 a day against one address; now it's 20 (a 1-in-50,000 chance
	// a day for a 6-digit code). The cap is loose enough that a person
	// mistyping never meets it, and a passkey still signs in when it's hit.
	otpDailyWrongMax = 20
	otpDailySendMax  = 10
)

// errOtpLocked: too many wrong codes for this email today.
var errOtpLocked = errors.New("too many wrong codes for this email today -- sign in with a passkey, or try again tomorrow")

// OtpStore is the emailed-one-time-code fallback -- the only way into an
// account that isn't a passkey ceremony, matching Acyn Wallet's model
// (see api/src/services/otpService.ts there: same 6-digit code, same
// request cooldown, same attempt cap, same salted-hash-not-plaintext
// storage).
type OtpStore struct {
	Pool *pgxpool.Pool
}

func hashOtp(email, code string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(email) + ":" + code))
	return hex.EncodeToString(sum[:])
}

func generateOtpCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

// Request generates and stores a code, returning it for the caller to
// email -- this package has no opinion on whether an email actually
// gets sent (the "don't leak whether this email has an account" decision
// belongs in handlers.go, not here).
func (s *OtpStore) Request(ctx context.Context, email, purpose string, payload map[string]any) (string, error) {
	email = strings.ToLower(strings.TrimSpace(email))

	var recentAt time.Time
	err := s.Pool.QueryRow(ctx, `
		SELECT created_at FROM core.otp_codes WHERE email = $1 AND purpose = $2 ORDER BY created_at DESC LIMIT 1
	`, email, purpose).Scan(&recentAt)
	if err != nil && err != pgx.ErrNoRows {
		return "", err
	}
	if err == nil && time.Since(recentAt) < otpCooldown {
		return "", errors.New("a code was already sent recently -- wait a moment before requesting another")
	}
	var sentToday int
	if err := s.Pool.QueryRow(ctx, `
		SELECT count(*) FROM core.otp_codes WHERE email = $1 AND created_at > now() - interval '24 hours'
	`, email).Scan(&sentToday); err != nil {
		return "", err
	}
	if sentToday >= otpDailySendMax {
		return "", errors.New("too many codes sent to this email today -- try again tomorrow")
	}

	code, err := generateOtpCode()
	if err != nil {
		return "", err
	}
	payloadJSON, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}

	if _, err := s.Pool.Exec(ctx, `
		INSERT INTO core.otp_codes (email, purpose, code_hash, payload, expires_at)
		VALUES ($1, $2, $3, $4, $5)
	`, email, purpose, hashOtp(email, code), payloadJSON, time.Now().Add(otpTTL)); err != nil {
		return "", err
	}
	return code, nil
}

// Verify consumes the most recent unconsumed code for (email, purpose)
// and returns its stored payload (for 'signup', the pending
// org_name/full_name a successful verification creates the account
// with).
func (s *OtpStore) Verify(ctx context.Context, email, purpose, code string) (map[string]any, error) {
	email = strings.ToLower(strings.TrimSpace(email))

	var id, codeHash string
	var expiresAt time.Time
	var consumedAt *time.Time
	var payloadRaw []byte

	if locked, err := s.lockedToday(ctx, email); err != nil {
		return nil, err
	} else if locked {
		return nil, errOtpLocked
	}

	err := s.Pool.QueryRow(ctx, `
		SELECT id, code_hash, expires_at, consumed_at, payload
		FROM core.otp_codes WHERE email = $1 AND purpose = $2 ORDER BY created_at DESC LIMIT 1
	`, email, purpose).Scan(&id, &codeHash, &expiresAt, &consumedAt, &payloadRaw)
	if err != nil {
		return nil, errors.New("invalid or expired code")
	}
	if consumedAt != nil || time.Now().After(expiresAt) {
		return nil, errors.New("invalid or expired code")
	}
	// Count the try before comparing, in one statement, so parallel
	// requests can't each get a guess past the cap.
	tag, err := s.Pool.Exec(ctx,
		`UPDATE core.otp_codes SET attempts = attempts + 1 WHERE id = $1 AND attempts < $2`, id, otpMaxAttempts)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, errors.New("too many attempts -- request a new code")
	}
	if subtle.ConstantTimeCompare([]byte(hashOtp(email, code)), []byte(codeHash)) != 1 {
		return nil, errors.New("invalid or expired code")
	}
	// Spend it once, even if two right answers race.
	tag, err = s.Pool.Exec(ctx, `UPDATE core.otp_codes SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`, id)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, errors.New("invalid or expired code")
	}

	var payload map[string]any
	if len(payloadRaw) > 0 {
		_ = json.Unmarshal(payloadRaw, &payload)
	}
	return payload, nil
}

// lockedToday reports whether this email has had otpDailyWrongMax wrong
// codes in the last 24 hours. A used code's last try was the right one.
func (s *OtpStore) lockedToday(ctx context.Context, email string) (bool, error) {
	var wrong int
	err := s.Pool.QueryRow(ctx, `
		SELECT coalesce(sum(attempts - CASE WHEN consumed_at IS NULL THEN 0 ELSE 1 END), 0)
		FROM core.otp_codes WHERE email = $1 AND created_at > now() - interval '24 hours'
	`, email).Scan(&wrong)
	return wrong >= otpDailyWrongMax, err
}
