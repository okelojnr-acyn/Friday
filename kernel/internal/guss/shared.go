package guss

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
)

// Shared Guss (owner 2026-12-24, system/dev/PLAN-SHARED-GUSS.md): on Friday
// Host's shared Friday (Friday Cloud), one Guss and one Telegram bot serve
// every business that turned it on. Nobody makes a bot; people press Link
// my Telegram. Its key ("fgs_shared_<secret>") acts for a business only
// when that business turned shared Guss on, and names it in X-Friday-Org.

const sharedKeyPrefix = "fgs_shared_"

// OrgHeader names the business a shared Guss call is about, both ways.
const OrgHeader = "X-Friday-Org"

// Shared is the shared Guss's settings; nil on every other Friday.
type Shared struct {
	keyHash string // sha256 of the key's secret
	Bot     string // its Telegram bot's username
	URL     string // its https address (pushes, chat from Friday)
	Token   string // its web token, for Friday's calls to it
}

// SharedFromEnv reads GUSS_SHARED_KEY, _BOT, _URL and _TOKEN; all four or
// nothing (a half-set shared Guss would link people to a bot that can't
// answer).
func SharedFromEnv() *Shared {
	key, bot, url, token := os.Getenv("GUSS_SHARED_KEY"), strings.TrimPrefix(os.Getenv("GUSS_SHARED_BOT"), "@"),
		os.Getenv("GUSS_SHARED_URL"), os.Getenv("GUSS_SHARED_TOKEN")
	if key == "" && bot == "" && url == "" && token == "" {
		return nil
	}
	secret, ok := strings.CutPrefix(key, sharedKeyPrefix)
	if _, err := validURL(url); !ok || len(secret) < 32 || !botUsernameRe.MatchString(bot) || err != nil || len(token) < 24 {
		log.Printf("shared Guss off: set GUSS_SHARED_KEY (fgs_shared_<32+ chars>), GUSS_SHARED_BOT, GUSS_SHARED_URL (https) and GUSS_SHARED_TOKEN (24+ chars)")
		return nil
	}
	return &Shared{keyHash: sha(secret), Bot: bot, URL: url, Token: token}
}

// sharedCaller: the request carries the shared Guss's key.
func (h *Handlers) sharedCaller(r *http.Request) bool {
	key, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	secret, ok := strings.CutPrefix(key, sharedKeyPrefix)
	return ok && h.Shared != nil && subtle.ConstantTimeCompare([]byte(h.Shared.keyHash), []byte(sha(secret))) == 1
}

// isShared: this business turned shared Guss on (and this Friday has one).
func (h *Handlers) isShared(ctx context.Context, orgID string) bool {
	if h.Shared == nil || orgID == "" {
		return false
	}
	var on bool
	h.Pool.QueryRow(ctx, `SELECT shared FROM core.guss_service WHERE org_id::text = $1`, orgID).Scan(&on)
	return on
}

// sharedOrg is the business a shared-key call acts for, ok only when that
// business turned shared Guss on.
func (h *Handlers) sharedOrg(r *http.Request) (string, bool) {
	org := r.Header.Get(OrgHeader)
	return org, h.sharedCaller(r) && h.isShared(r.Context(), org)
}

// SetShared (POST /guss/shared, the owner signed in): use the shared Guss.
// Guss may then record sales, stock and spending and read everything else
// that's on, except where the owner already decided.
func (h *Handlers) SetShared(w http.ResponseWriter, r *http.Request) {
	c, ok := auth.FromContext(r.Context())
	if !ok || c.Via != "" || c.Role != "owner" {
		writeError(w, http.StatusForbidden, "only the owner, signed in themselves, turns on Guss")
		return
	}
	if h.Shared == nil {
		writeError(w, http.StatusConflict, "this Friday has no shared Guss; add Guss in Friday Host")
		return
	}
	apps, err := h.installedApps(r.Context(), c.OrgID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "couldn't load apps")
		return
	}
	access := map[string]string{}
	for _, a := range apps {
		access[a] = "read"
	}
	for _, a := range []string{"invoicing", "inventory", "accounting"} {
		if _, on := access[a]; on {
			access[a] = "write"
		}
	}
	raw, _ := json.Marshal(access)
	// `$2 || access`: the owner's earlier choices win over these defaults.
	if _, err := h.Pool.Exec(r.Context(), `INSERT INTO core.guss_service (org_id, access, shared) VALUES ($1, $2, true)
		ON CONFLICT (org_id) DO UPDATE SET shared = true, access = $2::jsonb || core.guss_service.access, updated_at = now()`,
		c.OrgID, raw); err != nil {
		writeError(w, http.StatusInternalServerError, "couldn't turn on Guss")
		return
	}
	log.Printf("shared guss on: org %s", c.OrgID)
	go h.AccessChanged(c.OrgID)
	writeJSON(w, http.StatusOK, map[string]any{"shared": true, "bot": h.Shared.Bot})
}

// Whois (POST /guss/svc/shared/whois, shared key): {"telegram_id"} -> the
// business that Telegram user is in, with what Guss needs to talk like it
// (name, currency, time zone). Linked to several: the newest link.
// shortcut: no way to pick another business from Telegram yet; add
// /switch when someone works in two.
func (h *Handlers) Whois(w http.ResponseWriter, r *http.Request) {
	if !h.sharedCaller(r) {
		writeError(w, http.StatusUnauthorized, "invalid Guss service key")
		return
	}
	var body struct {
		TelegramID int64 `json:"telegram_id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&body); err != nil || body.TelegramID == 0 {
		writeError(w, http.StatusBadRequest, `send {"telegram_id": 123}`)
		return
	}
	var org, name, currency, tz string
	err := h.Pool.QueryRow(r.Context(), `SELECT l.org_id::text, o.name, o.currency, o.time_zone FROM core.guss_links l
		JOIN core.guss_service s ON s.org_id = l.org_id AND s.shared JOIN core.orgs o ON o.id = l.org_id
		WHERE l.telegram_id = $1 ORDER BY l.created_at DESC LIMIT 1`, body.TelegramID).Scan(&org, &name, &currency, &tz)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "not linked")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"org_id": org, "name": name, "currency": currency, "time_zone": tz})
}
