package auth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/acyn-innovation/friday/kernel/internal/access"
	"github.com/acyn-innovation/friday/kernel/internal/db"
	"github.com/acyn-innovation/friday/kernel/internal/mail"
)

// Handlers is every auth HTTP endpoint the kernel serves. Passwordless
// throughout -- a passkey (WebAuthn) ceremony or an emailed one-time
// code, no password field anywhere, matching Acyn Wallet's auth model
// (see README.md's "Passwordless everywhere" there).
type Handlers struct {
	Pool     *pgxpool.Pool
	Issuer   *Issuer
	WebAuthn *webauthn.WebAuthn
	Mailer   *mail.Mailer
	Otp      *OtpStore
	// WebURL is Friday's web address, for invite links.
	WebURL string
	// Demo: role -> email of the demo business's people (demo.go); empty
	// on every real Friday.
	Demo map[string]string
	// StartApps: the apps a business signing up here starts with (the
	// "other" trade; Apps & integrations then asks what it does). nil: all.
	StartApps []string
	// SMS texts `text` to `phone` through business orgID's own SMS
	// connection (Invoicing's /internal/sign-in-code). sent is false when
	// that business has no SMS or its daily cap is reached. nil: no SMS.
	SMS func(ctx context.Context, orgID, phone, text string) (sent bool, err error)
}

type registerRequest struct {
	OrgName  string `json:"org_name"`
	Email    string `json:"email"`
	FullName string `json:"full_name"`
}

type authResponse struct {
	Token string `json:"token"`
	OrgID string `json:"org_id"`
	Role  string `json:"role"`
	Email string `json:"email"`
}

var slugRe = regexp.MustCompile(`[^a-z0-9]+`)

func slugify(name string) string {
	s := slugRe.ReplaceAllString(strings.ToLower(strings.TrimSpace(name)), "-")
	return strings.Trim(s, "-")
}

// Register starts a signup: no account exists yet after this call --
// it stores the pending org_name/email/full_name and emails a one-time
// code (purpose "signup"). The account itself is only created once that
// code is verified (OtpVerify below), so an email nobody owns can never
// end up with a live org attached to it.
// selfSignupOff: Friday Host sets SELF_SIGNUP=0 on the installs it runs,
// where businesses are made by `kernel bootstrap` after Friday Host's own
// sign-up (trial, billing, plan caps). A self-hosted Friday leaves it unset.
func selfSignupOff() bool { return os.Getenv("SELF_SIGNUP") == "0" }

const signupElsewhere = "new businesses start at https://fridayhost.dev/signup"

func (h *Handlers) Register(w http.ResponseWriter, r *http.Request) {
	if selfSignupOff() {
		writeError(w, http.StatusForbidden, signupElsewhere)
		return
	}
	var req registerRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.OrgName == "" || req.Email == "" {
		writeError(w, http.StatusBadRequest, "org_name and email are required")
		return
	}

	ctx := r.Context()
	var exists bool
	if err := h.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM core.users WHERE email = $1)`, req.Email).Scan(&exists); err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	if exists {
		writeError(w, http.StatusConflict, "an account with that email already exists -- log in instead")
		return
	}
	if err := db.CheckOrgCap(ctx, h.Pool); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}

	code, err := h.Otp.Request(ctx, req.Email, "signup", map[string]any{
		"org_name":  req.OrgName,
		"full_name": req.FullName,
	})
	if err != nil {
		writeError(w, http.StatusTooManyRequests, err.Error())
		return
	}
	_ = h.Mailer.Send(req.Email, "Your Friday verification code",
		"Your verification code is "+code+". It expires in 10 minutes.")

	writeJSON(w, http.StatusAccepted, map[string]string{
		"message": "check your email for a verification code",
		"email":   req.Email,
	})
}

type otpRequestBody struct {
	Email string `json:"email"`
	// Instead of the email: a phone saved on the account (auth/phone.go).
	Phone string `json:"phone"`
}

// OtpRequest is the fallback login path's entry point: "email me a
// code." Deliberately the same response whether or not the email has an
// account -- only actually sends one when it does, so this endpoint
// can't be used to probe which emails are registered.
func (h *Handlers) OtpRequest(w http.ResponseWriter, r *http.Request) {
	var req otpRequestBody
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	ctx := r.Context()
	if strings.TrimSpace(req.Phone) != "" {
		h.smsLoginCode(ctx, req.Phone)
		writeJSON(w, http.StatusAccepted, map[string]string{"message": "if that phone is on an account, a code was sent"})
		return
	}
	if _, _, ok := findUserByEmail(ctx, h.Pool, req.Email); ok {
		if code, err := h.Otp.Request(ctx, req.Email, "login", nil); err == nil {
			_ = h.Mailer.Send(req.Email, "Your Friday login code",
				"Your login code is "+code+". It expires in 10 minutes.")
		}
	}
	writeJSON(w, http.StatusAccepted, map[string]string{
		"message": "if that email has an account, a code was sent",
	})
}

type otpVerifyBody struct {
	Email string `json:"email"`
	Phone string `json:"phone"`
	Code  string `json:"code"`
}

// OtpVerify completes either flow -- a brand new signup, or a fallback
// login for an existing account -- without the client needing to track
// which one it's in. Tries "login" first (the common case), then
// "signup" (which, on success, creates the account from the pending
// payload Register stored).
func (h *Handlers) OtpVerify(w http.ResponseWriter, r *http.Request) {
	var req otpVerifyBody
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	ctx := r.Context()
	// A phone's code is the account's own login code, kept under its email.
	if strings.TrimSpace(req.Phone) != "" {
		email, ok := emailForPhone(ctx, h.Pool, req.Phone)
		if !ok {
			writeError(w, http.StatusUnauthorized, "invalid or expired code")
			return
		}
		req.Email = email
	}

	if userID, _, ok := findUserByEmail(ctx, h.Pool, req.Email); ok {
		_, err := h.Otp.Verify(ctx, req.Email, "login", req.Code)
		if err == nil {
			h.issueSessionForUser(w, r, userID, req.Email)
			return
		}
		if errors.Is(err, errOtpLocked) {
			writeError(w, http.StatusTooManyRequests, err.Error())
			return
		}
	}

	payload, err := h.Otp.Verify(ctx, req.Email, "signup", req.Code)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "invalid or expired code")
		return
	}
	orgName, _ := payload["org_name"].(string)
	fullName, _ := payload["full_name"].(string)
	h.completeSignup(w, r, req.Email, orgName, fullName)
}

// completeSignup creates the org + user + owner membership + default
// app installs -- the same transaction the old password-based Register
// used to run inline, now the second half of the signup-OTP flow.
func (h *Handlers) completeSignup(w http.ResponseWriter, r *http.Request, email, orgName, fullName string) {
	// A code asked for before the switch was set can't finish a sign-up either.
	if selfSignupOff() {
		writeError(w, http.StatusForbidden, signupElsewhere)
		return
	}
	ctx := r.Context()
	tx, err := h.Pool.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	defer tx.Rollback(ctx)
	if err := db.CheckOrgCap(ctx, tx); err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, db.ErrOrgCap) {
			code = http.StatusForbidden
		}
		writeError(w, code, err.Error())
		return
	}

	var orgID string
	slug := slugify(orgName)
	if slug == "" {
		slug = slugify(email)
	}
	if err := tx.QueryRow(ctx,
		`INSERT INTO core.orgs (name, slug) VALUES ($1, $2) RETURNING id`,
		orgName, slug,
	).Scan(&orgID); err != nil {
		writeError(w, http.StatusConflict, "an org with that name already exists")
		return
	}

	var userID string
	if err := tx.QueryRow(ctx,
		`INSERT INTO core.users (email, full_name) VALUES ($1, $2) RETURNING id`,
		email, fullName,
	).Scan(&userID); err != nil {
		writeError(w, http.StatusConflict, "a user with that email already exists")
		return
	}

	if _, err := tx.Exec(ctx,
		`INSERT INTO core.memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
		orgID, userID,
	); err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}

	// New orgs start with a general set of apps (never an empty launcher,
	// never Properties or Web3 for a shop); the owner turns on the rest.
	if _, err := tx.Exec(ctx,
		`INSERT INTO core.app_installs (org_id, app_name)
		 SELECT $1, name FROM core.apps WHERE $2::text[] IS NULL OR name = ANY($2)`,
		orgID, h.StartApps,
	); err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}

	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}

	token, err := h.Issuer.IssueFor(r, userID, orgID, "owner", email)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not issue token")
		return
	}
	writeJSON(w, http.StatusCreated, authResponse{Token: token, OrgID: orgID, Role: "owner", Email: email})
}

// issueSessionForUser is the shared "I know who this is, log them in"
// tail end of both the OTP-login and passkey-login paths: look up their
// org/role and mint a JWT.
func (h *Handlers) issueSessionForUser(w http.ResponseWriter, r *http.Request, userID, email string) {
	ctx := r.Context()
	var orgID, role string
	if err := h.Pool.QueryRow(ctx,
		`SELECT org_id, role FROM core.memberships WHERE user_id = $1 ORDER BY created_at LIMIT 1`,
		userID,
	).Scan(&orgID, &role); err != nil {
		writeError(w, http.StatusForbidden, "user has no org membership")
		return
	}
	token, err := h.Issuer.IssueFor(r, userID, orgID, role, email)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not issue token")
		return
	}
	writeJSON(w, http.StatusOK, authResponse{Token: token, OrgID: orgID, Role: role, Email: email})
}

// PasskeyLoginOptions starts a *discoverable* (usernameless) login
// ceremony -- no email needed at all. This is the correct shape for
// "unknown credentials" too: go-webauthn's BeginLogin requires a user
// with at least one existing credential (it errors "Found no
// credentials for user" otherwise, which is what a plain email-keyed
// design hits for every brand-new account), so login instead asks for
// *any* resident passkey the browser has for this origin and resolves
// *which* account it belongs to afterward, in PasskeyLoginVerify, via
// the credential's own embedded user handle. Requires passkeys to be
// registered as resident/discoverable credentials -- see
// PasskeyRegisterOptions' WithResidentKeyRequirement, matching Acyn
// Wallet's own `residentKey: 'preferred'` registration setting.
func (h *Handlers) PasskeyLoginOptions(w http.ResponseWriter, r *http.Request) {
	// A passkey is the only factor, so the authenticator must check the
	// person (fingerprint, face, PIN), not just a tap. Guss step-up uses
	// these same options.
	assertion, session, err := h.WebAuthn.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not start passkey login: "+err.Error())
		return
	}
	sessionID, err := storeWebauthnChallenge(r.Context(), h.Pool, "login", session)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session_id": sessionID, "publicKey": assertion.Response})
}

// PasskeyLoginVerify finishes the discoverable login ceremony. The
// browser's chosen credential carries a `userHandle` -- the same bytes
// this account's WebAuthnID was set to at registration time (its real
// database id) -- which is how `resolveUser` below identifies the
// account without the client ever stating one. `session_id` is a query
// param (the request body is the raw WebAuthn assertion response JSON,
// which go-webauthn's FinishPasskeyLogin parses from r.Body itself).
func (h *Handlers) PasskeyLoginVerify(w http.ResponseWriter, r *http.Request) {
	sessionID := r.URL.Query().Get("session_id")
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "session_id query param is required")
		return
	}
	ctx := r.Context()

	session, err := consumeWebauthnChallenge(ctx, h.Pool, sessionID, "login")
	if err != nil {
		log.Printf("passkey login: consume challenge: %v", err)
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}

	parsed, err := protocol.ParseCredentialRequestResponse(r)
	if err != nil {
		log.Printf("passkey login: parse response: %v", err)
		writeError(w, http.StatusBadRequest, "the browser's passkey answer couldn't be read; try again")
		return
	}
	resolveUser := h.passkeyUserResolver(ctx, parsed, "passkey login")
	// A passkey this server never stored: the device made it but saving
	// it failed (2026-11-15: Windows Hello kept two such passkeys from the
	// "db error" registrations and offered one of them at sign-in). Say
	// so, and hand back its id so the page can ask the browser to forget
	// it (WebAuthn signalUnknownCredential).
	if !webauthnCredentialKnown(ctx, h.Pool, parsed.RawID) {
		credID := base64.RawURLEncoding.EncodeToString(parsed.RawID)
		log.Printf("passkey login: unknown credential %s", credID)
		writeJSON(w, http.StatusUnauthorized, map[string]string{
			"error":         "this device offered a passkey Friday doesn't have (left over from a set-up that didn't finish). Choose your other passkey in the prompt, or set up your fingerprint again",
			"code":          "unknown_credential",
			"credential_id": credID,
		})
		return
	}

	// Logged in full, not just a generic "could not be verified" --
	// this is the one error this codebase previously had zero
	// visibility into: a real report of "works once, then every
	// subsequent login fails" had no server-side evidence to diagnose
	// from, only the client's own generic message.
	user, cred, err := h.WebAuthn.ValidatePasskeyLogin(resolveUser, *session, parsed)
	if err != nil {
		log.Printf("passkey login: FinishPasskeyLogin: %v", err)
		writeError(w, http.StatusUnauthorized, "passkey authentication could not be verified")
		return
	}
	wu, ok := user.(*webauthnUser)
	if !ok {
		writeError(w, http.StatusInternalServerError, "unexpected user type")
		return
	}
	if err := recordWebauthnUse(ctx, h.Pool, cred); err != nil {
		log.Printf("passkey login: record use: %v", err)
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}

	h.issueSessionForUser(w, r, wu.id, wu.email)
}

// PasskeyRegisterOptions starts a ceremony to add a passkey to the
// *calling* account -- gated by RequireAuth, keyed off the caller's own
// JWT claims rather than a client-supplied email, so this can only ever
// add a credential to your own account, never anyone else's.
// WithResidentKeyRequirement is what makes the resulting passkey
// discoverable -- required for PasskeyLoginOptions' usernameless flow
// to be able to find it at all.
//
// `?purpose=pos` additionally constrains AuthenticatorAttachment to
// "platform" -- a real fingerprint/Face ID, not a roaming security key
// -- for the POS clock-in registration flow specifically
// (web/src/apps/pos/PosClockIn.tsx). This is a registration-time hint
// only: WebAuthn has no way to cryptographically enforce "platform-only"
// on a later assertion, so it's the practical mechanism, not a hard
// guarantee. The general "add a passkey to my account" flow (no
// purpose param) stays unconstrained -- an admin signing in from their
// laptop may legitimately want a security key.
func (h *Handlers) PasskeyRegisterOptions(w http.ResponseWriter, r *http.Request) {
	claims, ok := FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "missing or invalid token")
		return
	}
	ctx := r.Context()
	user, err := resolveWebauthnUser(ctx, h.Pool, claims)
	if err != nil {
		log.Printf("passkey register options (user %s): load user: %v", claims.Subject, err)
		writePasskeyError(w, err)
		return
	}
	log.Printf("passkey register options requested (user %s, purpose %q)", claims.Subject, r.URL.Query().Get("purpose"))

	// Required, not Preferred, in both branches below -- login
	// (PasskeyLoginOptions/Verify, this doc comment's own "required
	// for... to be able to find it at all") is always the discoverable/
	// usernameless ceremony, which can only ever see a resident
	// credential. Preferred let the authenticator/OS create a
	// non-resident one anyway, which registered fine but could then
	// never actually be found during login -- including via POS's own
	// "Scan to clock in," the exact bug PosClockIn.tsx's "New cashier?
	// Set up your fingerprint" flow was supposed to prevent a second
	// trip to the register for.
	registrationOpt := webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{
		ResidentKey:        protocol.ResidentKeyRequirementRequired,
		RequireResidentKey: protocol.ResidentKeyRequired(),
		UserVerification:   protocol.VerificationRequired,
	})
	if r.URL.Query().Get("purpose") == "pos" {
		registrationOpt = webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{
			AuthenticatorAttachment: protocol.Platform,
			ResidentKey:             protocol.ResidentKeyRequirementRequired,
			RequireResidentKey:      protocol.ResidentKeyRequired(),
			UserVerification:        protocol.VerificationRequired,
		})
	}
	// "client-device" hint (WebAuthn L3, honored by Chrome 128+): prefer
	// the device's own authenticator (Windows Hello, macOS/iOS, Android
	// screen lock) over a cloud password manager. Reported 2026-11-10:
	// Chrome defaulted to saving into Google Password Manager and failed
	// with "Can't reach Google Password Manager" on both the general and
	// POS flows. A hint only -- browsers that ignore it behave as before.
	hintOpt := webauthn.WithPublicKeyCredentialHints([]protocol.PublicKeyCredentialHints{
		protocol.PublicKeyCredentialHintClientDevice,
	})
	// excludeCredentials lists this person's existing passkeys, so a
	// device that already has one says so in its own prompt (the
	// browser's InvalidStateError, which PosClockIn explains) instead of
	// making a second credential.
	exclude := webauthn.WithExclusions(webauthn.Credentials(user.credentials).CredentialDescriptors())
	creation, session, err := h.WebAuthn.BeginRegistration(user, registrationOpt, hintOpt, exclude)
	if err != nil {
		log.Printf("passkey register options (user %s): BeginRegistration: %v", user.id, err)
		writeError(w, http.StatusBadRequest, "could not start passkey registration: "+err.Error())
		return
	}
	sessionID, err := storeWebauthnChallenge(ctx, h.Pool, "registration", session)
	if err != nil {
		log.Printf("passkey register options (user %s): store challenge: %v", user.id, err)
		writeError(w, http.StatusServiceUnavailable, "could not start fingerprint set-up right now -- try again in a moment")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session_id": sessionID, "publicKey": creation.Response})
}

// PasskeyRegisterVerify finishes that ceremony and stores the new
// credential. `device_label` is an optional query param (e.g. "MacBook
// Pro Touch ID") purely for the account's own passkey list -- it isn't
// used in verification. `session_id` (query param) is the id
// PasskeyRegisterOptions handed back.
func (h *Handlers) PasskeyRegisterVerify(w http.ResponseWriter, r *http.Request) {
	claims, ok := FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "missing or invalid token")
		return
	}
	sessionID := r.URL.Query().Get("session_id")
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "session_id query param is required")
		return
	}
	ctx := r.Context()
	// Every failure below is logged with the caller's user id (2026-11-10:
	// "passkey creation fails" reports had zero server-side evidence --
	// these paths returned errors without logging anything).
	user, err := resolveWebauthnUser(ctx, h.Pool, claims)
	if err != nil {
		log.Printf("passkey register verify (user %s): load user: %v", claims.Subject, err)
		writePasskeyError(w, err)
		return
	}
	session, err := consumeWebauthnChallenge(ctx, h.Pool, sessionID, "registration")
	if err != nil {
		log.Printf("passkey register verify (user %s): consume challenge: %v", claims.Subject, err)
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}

	cred, err := h.WebAuthn.FinishRegistration(user, *session, r)
	if err != nil {
		log.Printf("passkey register verify (user %s): FinishRegistration: %v", claims.Subject, err)
		writeError(w, http.StatusUnauthorized, "passkey registration could not be verified: "+err.Error())
		return
	}
	if err := storeWebauthnCredential(ctx, h.Pool, user.id, cred, r.URL.Query().Get("device_label")); err != nil {
		log.Printf("passkey register verify (user %s): store credential: %v", user.id, err)
		writePasskeyError(w, err)
		return
	}
	log.Printf("passkey registered for user %s", user.id)
	w.WriteHeader(http.StatusNoContent)
}

// writePasskeyError answers a registration failure with what the person
// can do about it. Only an unexpected database failure stays generic.
func writePasskeyError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errNoKernelAccount), errors.Is(err, errCredentialTaken):
		writeError(w, http.StatusConflict, err.Error())
	default:
		writeError(w, http.StatusServiceUnavailable, "could not save your fingerprint sign-in right now -- try again in a moment")
	}
}

func (h *Handlers) Me(w http.ResponseWriter, r *http.Request) {
	claims, ok := FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "missing or invalid token")
		return
	}
	// The name, so screens greet people by it (the till showed "OK" from
	// okothchris18@...). "" when it can't be read or was never given.
	var name string
	if h.Pool != nil {
		h.Pool.QueryRow(r.Context(), `SELECT coalesce(full_name, '') FROM core.users WHERE id::text = $1`, claims.Subject).Scan(&name)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user_id":   claims.Subject,
		"org_id":    claims.OrgID,
		"role":      claims.Role,
		"email":     claims.Email,
		"full_name": name,
		// Who sees what (least privilege): rule -> scope, from the same
		// rules every app enforces. The web gates nav, tiles and actions
		// on this instead of a second call to /orgs/me/permissions.
		"rules": access.All(claims.Role, claims.Perms),
	})
}

type ctxKey struct{}

func WithClaims(ctx context.Context, claims *Claims) context.Context {
	return context.WithValue(ctx, ctxKey{}, claims)
}

func FromContext(ctx context.Context) (*Claims, bool) {
	c, ok := ctx.Value(ctxKey{}).(*Claims)
	return c, ok
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// Refresh (POST /auth/refresh): a fresh token for the same device, with
// the person's access as it is now (after their role, jobs, locations or
// manager changed). Takes the current token even if it's now refused for
// stale access, but not a signed-out device's, an expired one, or an
// assistant's; and only while they still belong to the business.
func (h *Handlers) Refresh(w http.ResponseWriter, r *http.Request) {
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, "Bearer ") {
		writeError(w, http.StatusUnauthorized, "missing bearer token")
		return
	}
	claims, err := h.Issuer.Verify(strings.TrimPrefix(header, "Bearer "))
	if err != nil || claims.Via != "" {
		writeError(w, http.StatusUnauthorized, "sign in again")
		return
	}
	if claims.Sid != "" && h.Issuer.Sessions != nil && !h.Issuer.Sessions.Active(r.Context(), claims.Sid, claims.Subject) {
		writeError(w, http.StatusUnauthorized, "this device was signed out; sign in again")
		return
	}
	var role string
	if err := h.Pool.QueryRow(r.Context(), `SELECT role FROM core.memberships WHERE org_id::text = $1 AND user_id::text = $2`,
		claims.OrgID, claims.Subject).Scan(&role); err != nil {
		writeError(w, http.StatusUnauthorized, "you're no longer in this business")
		return
	}
	token, err := h.Issuer.issue(claims.Subject, claims.OrgID, role, claims.Email, claims.Sid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not issue token")
		return
	}
	forgetAccess(claims.OrgID, claims.Subject)
	writeJSON(w, http.StatusOK, authResponse{Token: token, OrgID: claims.OrgID, Role: role, Email: claims.Email})
}
