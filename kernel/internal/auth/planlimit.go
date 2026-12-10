package auth

// Friday Cloud's plan caps (core.orgs.max_stores / max_staff, set by
// `kernel limits`; 0 = no cap). Stores and staff are only created in the
// kernel, so the kernel refuses them here: HTTP 403, code "plan_limit".

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
)

const PlanLimitMessage = "Friday Cloud is for one store and up to 10 staff. Move to your own server in Friday Host to add more."

var ErrPlanLimit = errors.New(PlanLimitMessage)

func WritePlanLimit(w http.ResponseWriter) {
	writeJSON(w, http.StatusForbidden, map[string]string{"error": PlanLimitMessage, "code": "plan_limit"})
}

type rowQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// StoresFull: would one more store pass the cap? A store that already is
// one (exceptID) never counts against itself, so renaming stays possible.
func StoresFull(ctx context.Context, q rowQuerier, orgID, exceptID string) (bool, error) {
	var full bool
	err := q.QueryRow(ctx, `
		SELECT o.max_stores > 0
		   AND NOT EXISTS (SELECT 1 FROM core.locations WHERE org_id = o.id AND kind = 'store' AND id::text = $2)
		   AND (SELECT count(*) FROM core.locations WHERE org_id = o.id AND kind = 'store') >= o.max_stores
		FROM core.orgs o WHERE o.id::text = $1`, orgID, exceptID).Scan(&full)
	return full, err
}

// StaffFull: would one more person pass the cap? Members count, and with
// invites also the open invites (they hold a place).
func StaffFull(ctx context.Context, q rowQuerier, orgID string, withInvites bool, exceptEmail string) (bool, error) {
	var full bool
	err := q.QueryRow(ctx, `
		SELECT o.max_staff > 0 AND (SELECT count(*) FROM core.memberships WHERE org_id = o.id)
		   + CASE WHEN $2 THEN (SELECT count(*) FROM core.invites WHERE org_id = o.id AND accepted_at IS NULL
		       AND revoked_at IS NULL AND expires_at > now() AND lower(email) <> $3) ELSE 0 END >= o.max_staff
		FROM core.orgs o WHERE o.id::text = $1`, orgID, withInvites, exceptEmail).Scan(&full)
	return full, err
}

// Limits is what the web shows: the caps and what is used.
type Limits struct {
	MaxStores int `json:"max_stores"`
	MaxStaff  int `json:"max_staff"`
	Stores    int `json:"stores"`
	Staff     int `json:"staff"`
}

func OrgLimits(ctx context.Context, q rowQuerier, orgID string) (l Limits, err error) {
	err = q.QueryRow(ctx, `
		SELECT o.max_stores, o.max_staff,
		       (SELECT count(*) FROM core.locations WHERE org_id = o.id AND kind = 'store'),
		       (SELECT count(*) FROM core.memberships WHERE org_id = o.id)
		     + (SELECT count(*) FROM core.invites WHERE org_id = o.id AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now())
		FROM core.orgs o WHERE o.id::text = $1`, orgID).Scan(&l.MaxStores, &l.MaxStaff, &l.Stores, &l.Staff)
	return l, err
}
