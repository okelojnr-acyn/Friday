package guss

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/acyn-innovation/friday/kernel/internal/inbox"
)

// quiet: 21:00-07:00 in the person's own time zone, when notices arrive
// without a sound (owner default, 2026-11-25). They are never held back.
func quiet(t time.Time, tz string) bool {
	loc, err := time.LoadLocation(tz)
	if err != nil || tz == "" {
		loc = time.UTC
	}
	h := t.In(loc).Hour()
	return h >= 21 || h < 7
}

// telegramText: the inbox message, with a link to where it leads for
// someone with that role.
func telegramText(m inbox.Message, role, webURL string) string {
	return m.Title + ": " + m.Body + "\n" + strings.TrimRight(webURL, "/") + m.Path(role)
}

// telegramTextIn: for someone in several businesses, the message names the
// business, and its link carries it (?org=) so Friday opens that business.
func telegramTextIn(m inbox.Message, role, webURL, orgName, orgID string, several bool) string {
	if !several {
		return telegramText(m, role, webURL)
	}
	path := m.Path(role)
	sep := "?"
	if strings.Contains(path, "?") {
		sep = "&"
	}
	return orgName + " · " + m.Title + ": " + m.Body + "\n" + strings.TrimRight(webURL, "/") + path + sep + "org=" + orgID
}

// Notify sends an event's message (the same one the inbox files) to the
// people it names who have linked Telegram, through the business's Guss
// (POST /api/notify). The kernel's event queue calls it and retries on an
// error. Nobody linked, Guss not connected, or a Guss without /api/notify:
// nothing to send, not an error.
func (h *Handlers) Notify(ctx context.Context, orgID, typ string, payload []byte) error {
	var n inbox.Notice
	if err := json.Unmarshal(payload, &n); err != nil {
		return nil
	}
	to, err := inbox.Recipients(ctx, h.Pool, orgID, n)
	if err != nil || len(to) == 0 {
		return err
	}
	// News about the business (ToCan) goes through Guss only when the
	// business lets Guss read that app (Integrations, Guss): a Guss kept
	// out of Hospitality doesn't relay its orders. Personal notices
	// (your claim, your meeting) aren't app data shared with Guss.
	if n.ToCan != "" {
		acc, _, err := h.loadAccess(ctx, orgID)
		if err != nil {
			return err
		}
		if lvl := acc[strings.SplitN(typ, ".", 2)[0]]; lvl != "read" && lvl != "write" {
			return nil
		}
	}
	var orgTZ string
	_ = h.Pool.QueryRow(ctx, `SELECT time_zone FROM core.orgs WHERE id::text = $1`, orgID).Scan(&orgTZ)
	m, ok := inbox.Compose(typ, n, inbox.Zone(orgTZ))
	if !ok {
		return nil
	}
	rows, err := h.Pool.Query(ctx,
		`SELECT l.telegram_id, COALESCE(NULLIF(u.time_zone, ''), o.time_zone), mb.role, o.name,
		        (SELECT count(*) > 1 FROM core.memberships x WHERE x.user_id = l.user_id) FROM core.guss_links l
		 JOIN core.users u ON u.id = l.user_id JOIN core.orgs o ON o.id = l.org_id
		 JOIN core.memberships mb ON mb.org_id = l.org_id AND mb.user_id = l.user_id
		 WHERE l.org_id::text = $1 AND l.user_id::text = ANY($2) ORDER BY l.telegram_id`,
		orgID, to)
	if err != nil {
		return err
	}
	type target struct {
		id       int64
		tz, role string // tz: theirs, else the business's ("" = UTC)
		org      string
		several  bool // in more than one business: name this one
	}
	var targets []target
	for rows.Next() {
		var t target
		if rows.Scan(&t.id, &t.tz, &t.role, &t.org, &t.several) == nil {
			targets = append(targets, t)
		}
	}
	rows.Close()
	if len(targets) == 0 {
		return nil
	}
	c, err := h.load(ctx, orgID)
	if err != nil {
		return nil // Guss isn't connected here
	}
	// shortcut: a failure part-way retries everyone, so someone may get a
	// notice twice; track per person if that happens often.
	now := time.Now()
	for _, t := range targets {
		body := map[string]any{"telegram_id": t.id, "text": telegramTextIn(m, t.role, h.WebURL, t.org, orgID, t.several), "silent": quiet(now, t.tz)}
		status, err := h.callJSON(ctx, c, http.MethodPost, "/api/notify", body, nil)
		if err != nil {
			if strings.Contains(err.Error(), "404") || strings.Contains(err.Error(), "no Telegram bot") {
				log.Printf("guss notice for org %s skipped: %v", orgID, err)
				return nil // an older Guss, or one without a bot: retrying won't help
			}
			if status == http.StatusBadRequest {
				return nil
			}
			return err
		}
	}
	return nil
}

// AccessChanged tells the business's Guss that what its people may do
// changed (an app on or off, a role, a job, Guss's own access): it reads
// each person's buttons again on their next message instead of polling.
// Best effort: an older Guss (404) or none connected is fine.
func (h *Handlers) AccessChanged(orgID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	c, err := h.load(ctx, orgID)
	if err != nil {
		return // Guss isn't connected here
	}
	if _, err := h.callJSON(ctx, c, http.MethodPost, "/api/access-changed", map[string]any{}, nil); err != nil &&
		!strings.Contains(err.Error(), "404") {
		log.Printf("guss access-changed for org %s: %v", orgID, err)
	}
}

// ReadNewApps lets the business's Guss read apps just turned on that the
// owner never decided about (no entry in its access), so a restaurant's
// Guss answers "what's sold out" the day it becomes a restaurant. Read
// only: writing (a dish finished, rent recorded) stays the owner's choice,
// and an app set to "none" stays none. Then Guss is told to read its
// buttons again. Nothing happens for a business without Guss.
func (h *Handlers) ReadNewApps(orgID string, apps []string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	tag, err := h.Pool.Exec(ctx, `
		UPDATE core.guss_service SET updated_at = now(),
		       access = access || (SELECT coalesce(jsonb_object_agg(a, 'read'), '{}'::jsonb)
		                           FROM unnest($2::text[]) a WHERE NOT (access ? a))
		WHERE org_id = $1 AND EXISTS (SELECT 1 FROM unnest($2::text[]) a WHERE NOT (access ? a))`, orgID, apps)
	if err != nil {
		log.Printf("guss read for new apps, org %s: %v", orgID, err)
		return
	}
	if tag.RowsAffected() > 0 {
		log.Printf("guss may now read %v in org %s (turned on, never decided)", apps, orgID)
		h.AccessChanged(orgID)
	}
}
