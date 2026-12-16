package auth

// Passkey registration against a real Postgres (plan section 11). Runs
// when KERNEL_TEST_DATABASE_URL is set (CI's kernel job sets it); skips
// otherwise, so `go test ./...` on a laptop without Postgres still passes.

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/protocol/webauthncbor"
	"github.com/go-webauthn/webauthn/protocol/webauthncose"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/db"
)

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("KERNEL_TEST_DATABASE_URL")
	if url == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("KERNEL_TEST_DATABASE_URL must be set on CI")
		}
		t.Skip("KERNEL_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := db.Migrate(ctx, pool, "../../migrations"); err != nil {
		t.Fatal(err)
	}
	return pool
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// newOrg makes an org and returns its id.
func newOrg(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var id string
	s := "t-" + randHex(6)
	if err := pool.QueryRow(context.Background(),
		`INSERT INTO core.orgs (name, slug) VALUES ($1, $1) RETURNING id::text`, s).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func testHandlers(t *testing.T, pool *pgxpool.Pool) *Handlers {
	t.Helper()
	wa, err := NewWebAuthn("localhost", "Friday", []string{"http://localhost:5173"})
	if err != nil {
		t.Fatal(err)
	}
	return &Handlers{Pool: pool, WebAuthn: wa}
}

func claimsFor(sub, orgID, email string) *Claims {
	return &Claims{OrgID: orgID, Role: "owner", Email: email, RegisteredClaims: jwt.RegisteredClaims{Subject: sub}}
}

func fakeCred() *webauthn.Credential {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return &webauthn.Credential{ID: b, PublicKey: []byte("pk-" + randHex(4)), Authenticator: webauthn.Authenticator{SignCount: 1}}
}

func countCreds(t *testing.T, pool *pgxpool.Pool, userID string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM core.webauthn_credentials WHERE user_id = $1`, userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// A cashier who joined at the till (PosVerifyCode -> joinOrg) has no full
// name; registering twice on one device keeps one row, not a "db error".
func TestRegisterTwiceOnOneDeviceAfterPosJoin(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)
	ctx := context.Background()
	orgID := newOrg(t, pool)
	email := "cashier-" + randHex(4) + "@example.com"
	userID, err := h.joinOrg(ctx, email, "", orgID, "member")
	if err != nil {
		t.Fatal(err)
	}

	user, err := resolveWebauthnUser(ctx, pool, claimsFor(userID, orgID, email))
	if err != nil {
		t.Fatal(err)
	}
	if user.WebAuthnDisplayName() != email {
		t.Fatalf("display name should fall back to the email, got %q", user.WebAuthnDisplayName())
	}

	cred := fakeCred()
	if err := storeWebauthnCredential(ctx, pool, userID, cred, "Till 1"); err != nil {
		t.Fatal(err)
	}
	cred.Authenticator.SignCount = 7
	if err := storeWebauthnCredential(ctx, pool, userID, cred, ""); err != nil {
		t.Fatalf("second registration of the same credential: %v", err)
	}
	if n := countCreds(t, pool, userID); n != 1 {
		t.Fatalf("want 1 credential row, got %d", n)
	}
	var label string
	var sc int64
	_ = pool.QueryRow(ctx, `SELECT device_label, sign_count FROM core.webauthn_credentials WHERE user_id = $1`, userID).Scan(&label, &sc)
	if label != "Till 1" || sc != 7 {
		t.Fatalf("want label kept and sign count refreshed, got %q %d", label, sc)
	}

	// The next ceremony excludes the credential already on the device.
	user, _ = resolveWebauthnUser(ctx, pool, claimsFor(userID, orgID, email))
	creation, _, err := h.WebAuthn.BeginRegistration(user,
		webauthn.WithExclusions(webauthn.Credentials(user.credentials).CredentialDescriptors()))
	if err != nil {
		t.Fatal(err)
	}
	if len(creation.Response.CredentialExcludeList) != 1 {
		t.Fatalf("want 1 excluded credential, got %d", len(creation.Response.CredentialExcludeList))
	}
}

func TestSameCredentialForAnotherPersonIsRefused(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)
	ctx := context.Background()
	orgID := newOrg(t, pool)
	a, err := h.joinOrg(ctx, "a-"+randHex(4)+"@example.com", "A", orgID, "member")
	if err != nil {
		t.Fatal(err)
	}
	b, err := h.joinOrg(ctx, "b-"+randHex(4)+"@example.com", "B", orgID, "member")
	if err != nil {
		t.Fatal(err)
	}
	cred := fakeCred()
	if err := storeWebauthnCredential(ctx, pool, a, cred, ""); err != nil {
		t.Fatal(err)
	}
	if err := storeWebauthnCredential(ctx, pool, b, cred, ""); !errors.Is(err, errCredentialTaken) {
		t.Fatalf("want errCredentialTaken, got %v", err)
	}
	if countCreds(t, pool, a) != 1 || countCreds(t, pool, b) != 0 {
		t.Fatal("the first person's credential must stay theirs")
	}
}

// The owner's 2026-11-15 failure: a Friday Host SSO token whose subject
// is a Friday Host user id unknown here.
func TestFridayHostSSOTokenResolvesByEmailWithinItsOrg(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)
	ctx := context.Background()
	orgID := newOrg(t, pool)
	email := "Owner-" + randHex(4) + "@Example.com"
	kernelID, err := h.joinOrg(ctx, email, "Owner", orgID, "owner")
	if err != nil {
		t.Fatal(err)
	}
	fhSubject := "00000000-0000-4000-8000-" + randHex(6)

	user, err := resolveWebauthnUser(ctx, pool, claimsFor(fhSubject, orgID, "owner"+email[5:]))
	if err != nil {
		t.Fatalf("SSO token should resolve by email: %v", err)
	}
	if user.id != kernelID {
		t.Fatalf("want kernel user %s, got %s", kernelID, user.id)
	}

	otherOrg := newOrg(t, pool)
	if _, err := resolveWebauthnUser(ctx, pool, claimsFor(fhSubject, otherOrg, email)); !errors.Is(err, errNoKernelAccount) {
		t.Fatalf("an email outside the token's org must not resolve, got %v", err)
	}
	if _, err := resolveWebauthnUser(ctx, pool, claimsFor("not-a-uuid", orgID, "nobody@example.com")); !errors.Is(err, errNoKernelAccount) {
		t.Fatalf("unknown person: want errNoKernelAccount, got %v", err)
	}

	// Through the handler: options start, the challenge is stored, and an
	// unknown person gets a 409 that says what to do, not "db error".
	call := func(c *Claims) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/auth/passkey/register-options?purpose=pos", nil)
		req = req.WithContext(WithClaims(req.Context(), c))
		rec := httptest.NewRecorder()
		h.PasskeyRegisterOptions(rec, req)
		return rec
	}
	if rec := call(claimsFor(fhSubject, orgID, email)); rec.Code != http.StatusOK {
		t.Fatalf("register-options for an SSO owner: %d %s", rec.Code, rec.Body)
	}
	rec := call(claimsFor(fhSubject, orgID, "stranger@example.com"))
	var body map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if rec.Code != http.StatusConflict || body["error"] == "db error" {
		t.Fatalf("unknown person: want 409 with guidance, got %d %v", rec.Code, body)
	}
}

// The owner's 2026-11-15 sign-in failure: Windows Hello offered a passkey
// left over from a registration the server never stored.
func TestLoginWithAPasskeyTheServerNeverStoredSaysSo(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)

	rec := httptest.NewRecorder()
	h.PasskeyLoginOptions(rec, httptest.NewRequest(http.MethodPost, "/auth/passkey/login-options", nil))
	var opts struct {
		SessionID string `json:"session_id"`
	}
	json.Unmarshal(rec.Body.Bytes(), &opts)
	if opts.SessionID == "" {
		t.Fatalf("login options: %d %s", rec.Code, rec.Body)
	}

	b64 := base64.RawURLEncoding.EncodeToString
	rawID := []byte("orphan-" + randHex(8))
	clientData := []byte(`{"type":"webauthn.get","challenge":"abc","origin":"http://localhost:5173"}`)
	authData := make([]byte, 37) // rpIdHash, flags, sign count
	authData[32] = 0x05          // user present + verified
	body, _ := json.Marshal(map[string]any{
		"id": b64(rawID), "rawId": b64(rawID), "type": "public-key",
		"response": map[string]string{
			"clientDataJSON":    b64(clientData),
			"authenticatorData": b64(authData),
			"signature":         b64([]byte("sig")),
			"userHandle":        b64([]byte("30cd17cc-ce2a-4b95-a93f-82bf58b2d570")),
		},
	})
	rec = httptest.NewRecorder()
	h.PasskeyLoginVerify(rec, httptest.NewRequest(http.MethodPost, "/auth/passkey/login-verify?session_id="+opts.SessionID, bytes.NewReader(body)))
	var out map[string]string
	json.Unmarshal(rec.Body.Bytes(), &out)
	if rec.Code != http.StatusUnauthorized || out["code"] != "unknown_credential" || out["credential_id"] != b64(rawID) {
		t.Fatalf("got %d %v", rec.Code, out)
	}
}

// testAuthenticator signs WebAuthn assertions with a real P-256 key, so a
// sign-in goes through go-webauthn's full checks, flags included.
type testAuthenticator struct {
	key    *ecdsa.PrivateKey
	credID []byte
}

func newTestAuthenticator(t *testing.T) *testAuthenticator {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	return &testAuthenticator{key: key, credID: id}
}

// cosePublicKey is the key as an authenticator reports it at registration.
func (a *testAuthenticator) cosePublicKey(t *testing.T) []byte {
	t.Helper()
	b, err := webauthncbor.Marshal(webauthncose.EC2PublicKeyData{
		PublicKeyData: webauthncose.PublicKeyData{KeyType: int64(webauthncose.EllipticKey), Algorithm: int64(webauthncose.AlgES256)},
		Curve:         1, // P-256
		XCoord:        a.key.PublicKey.X.FillBytes(make([]byte, 32)),
		YCoord:        a.key.PublicKey.Y.FillBytes(make([]byte, 32)),
	})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// Authenticator data flag bits.
const (
	flagUP = 0x01
	flagUV = 0x04
	flagBE = 0x08
	flagBS = 0x10
	// A synced passkey (Google Password Manager, iCloud Keychain): backup
	// eligible and backed up. Its counter stays 0.
	syncedFlags = flagUP | flagUV | flagBE | flagBS
	// A device-bound one (Windows Hello).
	deviceFlags = flagUP | flagUV
)

// signIn runs PasskeyLoginOptions + PasskeyLoginVerify as the browser would.
func (a *testAuthenticator) signIn(t *testing.T, h *Handlers, userID string, flags byte) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.PasskeyLoginOptions(rec, httptest.NewRequest(http.MethodPost, "/auth/passkey/login-options", nil))
	var opts struct {
		SessionID string `json:"session_id"`
		PublicKey struct {
			Challenge string `json:"challenge"`
		} `json:"publicKey"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &opts); err != nil || opts.SessionID == "" {
		t.Fatalf("login options: %d %s", rec.Code, rec.Body)
	}

	b64 := base64.RawURLEncoding.EncodeToString
	clientData := []byte(`{"type":"webauthn.get","challenge":"` + opts.PublicKey.Challenge + `","origin":"http://localhost:5173"}`)
	rpHash := sha256.Sum256([]byte("localhost"))
	authData := append(rpHash[:], flags, 0, 0, 0, 0) // counter 0, as synced passkeys send
	cdHash := sha256.Sum256(clientData)
	digest := sha256.Sum256(append(append([]byte{}, authData...), cdHash[:]...))
	sig, err := ecdsa.SignASN1(rand.Reader, a.key, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]any{
		"id": b64(a.credID), "rawId": b64(a.credID), "type": "public-key",
		"response": map[string]string{
			"clientDataJSON":    b64(clientData),
			"authenticatorData": b64(authData),
			"signature":         b64(sig),
			"userHandle":        b64([]byte(userID)),
		},
	})
	rec = httptest.NewRecorder()
	h.PasskeyLoginVerify(rec, httptest.NewRequest(http.MethodPost, "/auth/passkey/login-verify?session_id="+opts.SessionID, bytes.NewReader(body)))
	return rec
}

func newPasskeyUser(t *testing.T, h *Handlers) string {
	t.Helper()
	userID, err := h.joinOrg(context.Background(), "pk-"+randHex(4)+"@example.com", "Pat", newOrg(t, h.Pool), "member")
	if err != nil {
		t.Fatal(err)
	}
	return userID
}

// The owner's 2026-12-16 report: phone and Google Password Manager
// passkeys never signed in. A passkey saved before 0034 has no stored
// flags; its first sign-in supplies them, and later ones are checked.
func TestSyncedPasskeySavedBeforeFlagsWereStoredSignsIn(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)
	h.Issuer = NewIssuer("test-secret-test-secret-test-secret", time.Hour)
	ctx := context.Background()
	userID := newPasskeyUser(t, h)
	a := newTestAuthenticator(t)
	// Saved the way the kernel did before 0034: no flags.
	if _, err := pool.Exec(ctx, `INSERT INTO core.webauthn_credentials (user_id, credential_id, public_key, sign_count)
		VALUES ($1, $2, $3, 0)`, userID, base64.RawURLEncoding.EncodeToString(a.credID),
		base64.RawURLEncoding.EncodeToString(a.cosePublicKey(t))); err != nil {
		t.Fatal(err)
	}

	for i := 1; i <= 2; i++ {
		if rec := a.signIn(t, h, userID, syncedFlags); rec.Code != http.StatusOK {
			t.Fatalf("sign-in %d: %d %s", i, rec.Code, rec.Body)
		}
	}
	var be *bool
	var used *time.Time
	if err := pool.QueryRow(ctx, `SELECT backup_eligible, last_used_at FROM core.webauthn_credentials WHERE user_id = $1`, userID).
		Scan(&be, &used); err != nil {
		t.Fatal(err)
	}
	if be == nil || !*be || used == nil {
		t.Fatalf("flags not saved after sign-in: backup_eligible=%v last_used_at=%v", be, used)
	}
}

// A synced passkey registered now keeps its flags and signs in; a
// device-bound one that suddenly claims to be synced is still refused.
func TestPasskeyFlagsAreStoredAtRegistration(t *testing.T) {
	pool := testPool(t)
	h := testHandlers(t, pool)
	h.Issuer = NewIssuer("test-secret-test-secret-test-secret", time.Hour)
	ctx := context.Background()

	for _, tc := range []struct {
		name       string
		storedBE   bool
		flags      byte
		wantStatus int
	}{
		{"synced", true, syncedFlags, http.StatusOK},
		{"device-bound", false, deviceFlags, http.StatusOK},
		{"device-bound claiming synced", false, syncedFlags, http.StatusUnauthorized},
	} {
		t.Run(tc.name, func(t *testing.T) {
			userID := newPasskeyUser(t, h)
			a := newTestAuthenticator(t)
			cred := &webauthn.Credential{
				ID:        a.credID,
				PublicKey: a.cosePublicKey(t),
				Flags:     webauthn.CredentialFlags{UserPresent: true, UserVerified: true, BackupEligible: tc.storedBE, BackupState: tc.storedBE},
				Transport: []protocol.AuthenticatorTransport{protocol.Internal, protocol.Hybrid},
			}
			if err := storeWebauthnCredential(ctx, pool, userID, cred, ""); err != nil {
				t.Fatal(err)
			}
			if rec := a.signIn(t, h, userID, tc.flags); rec.Code != tc.wantStatus {
				t.Fatalf("want %d, got %d %s", tc.wantStatus, rec.Code, rec.Body)
			}
			var transports []string
			_ = pool.QueryRow(ctx, `SELECT transports FROM core.webauthn_credentials WHERE user_id = $1`, userID).Scan(&transports)
			if len(transports) != 2 {
				t.Fatalf("transports not stored: %v", transports)
			}
		})
	}
}
