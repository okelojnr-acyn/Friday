package guss

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
)

// One-tap Telegram linking (plan 16.2). Friday makes a code for the
// signed-in person and opens Guss with it (t.me/<bot>?start=link-<code>);
// Guss redeems it with its service key. The code is the person's own
// proof: only someone signed in to Friday can make one, and it works once,
// for 15 minutes.

const webCodeTTL = 15 * time.Minute

var botUsernameRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{3,31}$`)

// SetBot (POST /guss/svc/bot): Guss reports its Telegram bot's username.
func (h *Handlers) SetBot(w http.ResponseWriter, r *http.Request) {
	org, ok := h.requireService(w, r)
	if !ok {
		return
	}
	var body struct {
		Username string `json:"username"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&body); err != nil ||
		!botUsernameRe.MatchString(strings.TrimPrefix(body.Username, "@")) {
		writeError(w, http.StatusBadRequest, `send {"username": "MyShopBot"}`)
		return
	}
	if _, err := h.Pool.Exec(r.Context(),
		`UPDATE core.guss_service SET bot_username = $2, updated_at = now() WHERE org_id = $1`,
		org, strings.TrimPrefix(body.Username, "@")); err != nil {
		writeError(w, http.StatusInternalServerError, "couldn't save the bot")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// WebLinkCode (POST /guss/link-code): a one-time code for the signed-in
// person and the Telegram link that hands it to Guss.
func (h *Handlers) WebLinkCode(w http.ResponseWriter, r *http.Request) {
	c, ok := auth.FromContext(r.Context())
	if !ok || c.Via != "" || c.Role == "viewer" {
		writeError(w, http.StatusForbidden, "sign in to Friday yourself to link your Telegram")
		return
	}
	var req struct {
		SessionOnly bool `json:"session_only"`
	}
	json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req)
	sid, ok := h.linkSid(w, c, req.SessionOnly)
	if !ok {
		return
	}
	h.writeWebLink(w, r, c.OrgID, c.Subject, sid)
}

// writeWebLink answers with a one-time t.me link (15 minutes) that ties
// whoever opens it in Telegram to `userID`, once (Redeem).
func (h *Handlers) writeWebLink(w http.ResponseWriter, r *http.Request, orgID, userID, sid string) {
	bot := botUsername(r, h, orgID)
	if bot == "" {
		writeError(w, http.StatusConflict, "Guss hasn't told Friday its Telegram bot yet; update Guss, or send /link to it")
		return
	}
	b := make([]byte, 18)
	if _, err := rand.Read(b); err != nil {
		writeError(w, http.StatusInternalServerError, "couldn't make a code")
		return
	}
	code := base64.RawURLEncoding.EncodeToString(b)
	if _, err := h.Pool.Exec(r.Context(),
		`INSERT INTO core.guss_web_codes (code_hash, org_id, user_id, expires_at, sid) VALUES ($1, $2, $3::uuid, now() + $4::interval, $5)`,
		sha("web:"+code), orgID, userID, "15 minutes", sid); err != nil {
		writeError(w, http.StatusInternalServerError, "couldn't save the code")
		return
	}
	log.Printf("guss web link code issued: org %s, user %s", orgID, userID)
	writeJSON(w, http.StatusOK, map[string]any{
		"link": "https://t.me/" + bot + "?start=link-" + code, "bot": bot, "expires_in": int(webCodeTTL.Seconds()),
	})
}

// CashierLinkCode (POST /guss/link-code/{user_id}): an owner or admin makes
// the one-time Telegram link for a till-only cashier, who has no email and
// so can't sign in to Friday to press Link my Telegram. Only for till-only
// cashiers of this business: nobody can tie a Telegram to an account that
// has an email (or more than the member role) this way.
func (h *Handlers) CashierLinkCode(w http.ResponseWriter, r *http.Request) {
	c, ok := auth.FromContext(r.Context())
	if !ok || c.Via != "" || (c.Role != "owner" && c.Role != "admin") {
		writeError(w, http.StatusForbidden, "only an owner or admin, signed in themselves, can link a cashier's Telegram")
		return
	}
	target := r.PathValue("user_id")
	var email, role string
	err := h.Pool.QueryRow(r.Context(), `SELECT u.email, m.role FROM core.memberships m JOIN core.users u ON u.id = m.user_id
		WHERE m.org_id = $1 AND u.id::text = $2`, c.OrgID, target).Scan(&email, &role)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "no such person in this business")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "couldn't look the person up")
		return
	}
	if !auth.IsTillOnly(email) || role != "member" {
		writeError(w, http.StatusConflict, "only a cashier added without an email is linked this way; anyone else presses Link my Telegram in Friday themselves")
		return
	}
	log.Printf("guss cashier link: org %s, by %s, for %s", c.OrgID, c.Subject, target)
	h.writeWebLink(w, r, c.OrgID, target, "")
}

// Redeem (POST /guss/svc/redeem): {"code", "telegram_id", "name"} from
// Guss's /start link-<code>: links that Telegram user to the person who
// made the code, once.
func (h *Handlers) Redeem(w http.ResponseWriter, r *http.Request) {
	// The shared Guss doesn't know the business yet: the code says which.
	org, ok := h.service(r)
	byCode := !ok && h.sharedCaller(r) && r.Header.Get(OrgHeader) == ""
	if !ok && !byCode {
		writeError(w, http.StatusUnauthorized, "invalid Guss service key")
		return
	}
	var body struct {
		Code       string `json:"code"`
		TelegramID int64  `json:"telegram_id"`
		Name       string `json:"name"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&body); err != nil || body.TelegramID == 0 || body.Code == "" {
		writeError(w, http.StatusBadRequest, `send {"code": "...", "telegram_id": 123, "name": "..."}`)
		return
	}
	var userID, sid string
	q := `DELETE FROM core.guss_web_codes WHERE code_hash = $1 AND org_id::text = $2 AND expires_at > now() RETURNING org_id::text, user_id::text, sid`
	if byCode {
		q = `DELETE FROM core.guss_web_codes WHERE code_hash = $1 AND $2 = '' AND expires_at > now()
			AND org_id IN (SELECT org_id FROM core.guss_service WHERE shared) RETURNING org_id::text, user_id::text, sid`
	}
	err := h.Pool.QueryRow(r.Context(), q, sha("web:"+body.Code), org).Scan(&org, &userID, &sid)
	if errors.Is(err, pgx.ErrNoRows) {
		log.Printf("guss redeem: no open web code for org %s", org)
		writeError(w, http.StatusNotFound, "that link has expired or was used; press Link my Telegram in Friday again")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "couldn't check the code")
		return
	}
	if _, err := h.Pool.Exec(r.Context(),
		`INSERT INTO core.guss_links (org_id, telegram_id, telegram_name, user_id, sid) VALUES ($1, $2, $3, $4::uuid, $5)
		 ON CONFLICT (org_id, telegram_id) DO UPDATE SET user_id = EXCLUDED.user_id, telegram_name = EXCLUDED.telegram_name, sid = EXCLUDED.sid,
		   created_at = now()`,
		org, body.TelegramID, body.Name, userID, sid); err != nil {
		writeError(w, http.StatusInternalServerError, "couldn't save the link")
		return
	}
	var email, role string
	h.Pool.QueryRow(r.Context(), `SELECT u.email, m.role FROM core.users u JOIN core.memberships m ON m.user_id = u.id AND m.org_id = $1 WHERE u.id::text = $2`,
		org, userID).Scan(&email, &role)
	log.Printf("guss linked by web code: org %s, telegram %d, user %s", org, body.TelegramID, userID)
	writeJSON(w, http.StatusOK, map[string]any{"org_id": org, "email": email, "role": role, "guss_role": GussRole(role)})
}

// linkSid is the session a new link is tied to: "" for a lasting link, or
// the sign-in's own when asked for (or on the demo Friday). It has answered
// when ok is false.
func (h *Handlers) linkSid(w http.ResponseWriter, c *auth.Claims, asked bool) (string, bool) {
	if !asked && !h.SessionOnly {
		return "", true
	}
	if c.Sid == "" {
		writeError(w, http.StatusConflict, "sign out and in again to link Telegram for this sign-in only")
		return "", false
	}
	return c.Sid, true
}

// sessionIdle: a sign-in not used for this long has expired (the session
// TTL in cmd/kernel); a session-only link ends with it.
const sessionIdle = 24 * time.Hour

// sessionLive reads (never refreshes: Guss mustn't keep a web sign-in
// alive) whether sid is still a live sign-in of userID.
func (h *Handlers) sessionLive(ctx context.Context, sid, userID string) bool {
	var live bool
	err := h.Pool.QueryRow(ctx, `SELECT revoked_at IS NULL AND last_seen_at > now() - make_interval(secs => $3)
		FROM core.sessions WHERE id::text = $1 AND user_id::text = $2`, sid, userID, sessionIdle.Seconds()).Scan(&live)
	return err == nil && live
}
