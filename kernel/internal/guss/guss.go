// Package guss lets Friday's web app talk to the org's Guss (the shop
// assistant) through the kernel. The org saves Guss's address and token
// as the "guss" integration; the browser never sees the token, it only
// calls these routes with its Friday session.
package guss

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/acyn-innovation/friday/kernel/internal/sealed"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/acyn-innovation/friday/kernel/internal/auth"
)

type Handlers struct {
	Pool *pgxpool.Pool
	// Box opens the stored Guss connection (sealed with FRIDAY_SECRETS_KEY).
	Box *sealed.Box
	// Issuer signs the short-lived tokens Guss gets for linked people.
	Issuer *auth.Issuer
	// Client is replaced in tests; nil means the SSRF-safe default.
	Client *http.Client
	// WebURL is Friday's web address, for step-up links.
	WebURL string
	// SessionOnly: every Telegram link lasts only as long as the Friday
	// sign-in that made it (the public demo Friday). Others can ask for it.
	SessionOnly bool
	// Shared is Friday Host's shared Guss (Friday Cloud); nil elsewhere.
	Shared *Shared
}

type config struct {
	URL   string `json:"url"`
	Token string `json:"token"`
	Org   string `json:"-"` // set for the shared Guss: the business a call is about
}

var errNotConnected = errors.New("Guss isn't connected for this organisation")

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (h *Handlers) load(ctx context.Context, orgID string) (config, error) {
	var raw []byte
	err := h.Pool.QueryRow(ctx,
		`SELECT config FROM core.integration_credentials WHERE org_id = $1 AND provider = 'guss'`, orgID).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		// A business's own Guss wins; else the shared one, if it's on.
		if h.isShared(ctx, orgID) {
			return config{URL: h.Shared.URL, Token: h.Shared.Token, Org: orgID}, nil
		}
		return config{}, errNotConnected
	}
	if err != nil {
		return config{}, err
	}
	if raw, err = h.Box.Open(raw); err != nil {
		return config{}, err
	}
	var c config
	if json.Unmarshal(raw, &c) != nil || c.URL == "" || c.Token == "" {
		return config{}, errNotConnected
	}
	return c, nil
}

// validURL accepts only https URLs with a host name or public IP.
func validURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(raw), "/"))
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return nil, errors.New("Guss's address must be an https:// URL")
	}
	return u, nil
}

// blockPrivate refuses connections to loopback, private, link-local and
// other non-public addresses, checked on the address actually dialled
// (after DNS), so a saved URL can't be used to reach the kernel's own
// network.
func blockPrivate(_, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	ip := net.ParseIP(host)
	if ip == nil || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsUnspecified() || ip.IsMulticast() || ip.IsInterfaceLocalMulticast() {
		return fmt.Errorf("refusing to connect to non-public address %s", host)
	}
	return nil
}

func (h *Handlers) client() *http.Client {
	if h.Client != nil {
		return h.Client
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second, Control: blockPrivate}
	return &http.Client{
		Timeout: 60 * time.Second,
		Transport: &http.Transport{
			DialContext:         dialer.DialContext,
			TLSHandshakeTimeout: 10 * time.Second,
			MaxIdleConns:        10,
			IdleConnTimeout:     60 * time.Second,
		},
		// Guss answers directly; a redirect could point anywhere.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// call forwards one request to Guss and returns its {"reply": ...}.
func (h *Handlers) call(ctx context.Context, c config, method, path string, body any) (string, int, error) {
	var out struct {
		Reply string `json:"reply"`
	}
	status, err := h.callJSON(ctx, c, method, path, body, &out)
	return out.Reply, status, err
}

// callJSON forwards one request to Guss and decodes its answer into out.
// Upstream failures are 424, never 502: Cloudflare (in front of the
// kernel) swaps 502s for its own page without CORS headers, so the
// browser only saw "can't reach the server" instead of Guss's reason.
func (h *Handlers) callJSON(ctx context.Context, c config, method, path string, body, out any) (int, error) {
	base, err := validURL(c.URL)
	if err != nil {
		return http.StatusBadRequest, err
	}
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, base.String()+path, rd)
	if err != nil {
		return http.StatusFailedDependency, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")
	if c.Org != "" {
		req.Header.Set(OrgHeader, c.Org)
	}
	resp, err := h.client().Do(req)
	if err != nil {
		return http.StatusFailedDependency, errors.New("couldn't reach Guss; check it's running and its address on the Integrations page")
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	var e struct {
		Error string `json:"error"`
	}
	json.Unmarshal(raw, &e)
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return http.StatusFailedDependency, errors.New("Guss refused the token saved on the Integrations page")
	case resp.StatusCode >= 400:
		msg := e.Error
		if msg == "" {
			msg = fmt.Sprintf("Guss answered %d", resp.StatusCode)
		}
		status := http.StatusFailedDependency
		if resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusTooManyRequests {
			status = resp.StatusCode
		}
		return status, errors.New(msg)
	}
	if out != nil {
		json.Unmarshal(raw, out)
	}
	return http.StatusOK, nil
}

// actor is who is asking Guss: the signed-in Friday person with their
// role in Guss's chain of command (owner, admin -> manager, member ->
// staff). Guss checks it like a Telegram user's role.
func actor(c *auth.Claims) map[string]string {
	return map[string]string{"id": "friday:" + c.Subject, "name": c.Email, "role": GussRole(c.Role)}
}

// Status says whether Guss is connected (GET /guss/status, any member), and
// whether this person has linked their Telegram to it (the setup guide).
func (h *Handlers) Status(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	_, err := h.load(r.Context(), claims.OrgID)
	if err != nil && !errors.Is(err, errNotConnected) {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	var linked bool
	if err == nil {
		h.Pool.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM core.guss_links WHERE org_id = $1 AND user_id::text = $2)`,
			claims.OrgID, claims.Subject).Scan(&linked)
	}
	// shared_available: the setup guide offers "Use Guss" with one tap.
	writeJSON(w, http.StatusOK, map[string]bool{"connected": err == nil, "linked": linked,
		"shared": h.isShared(r.Context(), claims.OrgID), "shared_available": h.Shared != nil})
}

// Chat sends a message to Guss (POST /guss/chat). Recording sales and
// stock writes to the books, so viewers can't.
func (h *Handlers) Chat(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if claims.Role == "viewer" {
		writeError(w, http.StatusForbidden, "viewers can read reports but can't record anything")
		return
	}
	var req struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	c, err := h.load(r.Context(), claims.OrgID)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	// One conversation per Friday user, so "undo" undoes your own entry.
	reply, status, err := h.call(r.Context(), c, http.MethodPost, "/api/chat",
		map[string]any{"conversation_id": "friday:" + claims.Subject, "text": req.Text, "actor": actor(claims)})
	if err != nil {
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"reply": reply})
}

// Report returns Guss's day/week/month report (GET /guss/report?window=).
func (h *Handlers) Report(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	window := r.URL.Query().Get("window")
	if window != "day" && window != "week" && window != "month" {
		writeError(w, http.StatusBadRequest, "window must be day, week or month")
		return
	}
	c, err := h.load(r.Context(), claims.OrgID)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	// Who's asking, so staff get their own report (Guss reads Friday as them).
	a := actor(claims)
	if claims.Role == "viewer" {
		a["role"] = "manager" // read-only here: viewers read the whole shop's report
	}
	q := url.Values{"window": {window}, "actor_id": {a["id"]}, "actor_name": {a["name"]}, "actor_role": {a["role"]}}
	reply, status, err := h.call(r.Context(), c, http.MethodGet, "/api/report?"+q.Encode(), nil)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"reply": reply})
}

// Voids lists Guss's void requests waiting for a decision (GET
// /guss/voids, owners and admins: the people who can decide them).
func (h *Handlers) Voids(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if !isAdmin(claims) {
		writeError(w, http.StatusForbidden, "only owners and admins decide void requests")
		return
	}
	c, err := h.load(r.Context(), claims.OrgID)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	var out struct {
		Requests []json.RawMessage `json:"requests"`
	}
	if status, err := h.callJSON(r.Context(), c, http.MethodGet, "/api/voids", nil, &out); err != nil {
		writeError(w, status, err.Error())
		return
	}
	if out.Requests == nil {
		out.Requests = []json.RawMessage{}
	}
	writeJSON(w, http.StatusOK, out)
}

// DecideVoid approves or rejects one (POST /guss/voids/{number}
// {"approve": true}), as the signed-in owner or admin; Guss applies the
// same rules as in Telegram (an admin can't overrule the owner).
func (h *Handlers) DecideVoid(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.FromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if !isAdmin(claims) {
		writeError(w, http.StatusForbidden, "only owners and admins decide void requests")
		return
	}
	number, err := strconv.ParseInt(r.PathValue("number"), 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "number must be a number")
		return
	}
	var req struct {
		Approve bool `json:"approve"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, `send {"approve": true|false}`)
		return
	}
	c, err := h.load(r.Context(), claims.OrgID)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	reply, status, err := h.call(r.Context(), c, http.MethodPost, "/api/voids/decide",
		map[string]any{"number": number, "approve": req.Approve, "actor": actor(claims)})
	if err != nil {
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"reply": reply})
}
