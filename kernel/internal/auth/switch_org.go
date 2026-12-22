package auth

import (
	"encoding/json"
	"net/http"
)

type myOrg struct {
	OrgID   string `json:"org_id"`
	Name    string `json:"name"`
	Role    string `json:"role"`
	Current bool   `json:"current"`
}

// MyOrgs (GET /auth/orgs): every business the signed-in person belongs to,
// for the organisation switcher. Sign-in lands on the oldest membership, so
// without this a person in two businesses could never reach the second.
func (h *Handlers) MyOrgs(w http.ResponseWriter, r *http.Request) {
	claims, ok := FromContext(r.Context())
	if !ok || claims.Via != "" {
		writeError(w, http.StatusUnauthorized, "missing or invalid token")
		return
	}
	rows, err := h.Pool.Query(r.Context(),
		`SELECT o.id::text, o.name, m.role FROM core.memberships m JOIN core.orgs o ON o.id = m.org_id
		 WHERE m.user_id::text = $1 ORDER BY m.created_at`, claims.Subject)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "db error")
		return
	}
	defer rows.Close()
	out := []myOrg{}
	for rows.Next() {
		var o myOrg
		if err := rows.Scan(&o.OrgID, &o.Name, &o.Role); err != nil {
			writeError(w, http.StatusInternalServerError, "db error")
			return
		}
		o.Current = o.OrgID == claims.OrgID
		out = append(out, o)
	}
	writeJSON(w, http.StatusOK, out)
}

// SwitchOrg (POST /auth/switch-org {"org_id"}): a token for another business
// the person belongs to, on the same device session. Membership is checked
// in the database, never taken from the request; a till or assistant token
// (Via) can't switch.
func (h *Handlers) SwitchOrg(w http.ResponseWriter, r *http.Request) {
	claims, ok := FromContext(r.Context())
	if !ok || claims.Via != "" {
		writeError(w, http.StatusUnauthorized, "sign in again")
		return
	}
	var req struct {
		OrgID string `json:"org_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.OrgID == "" {
		writeError(w, http.StatusBadRequest, "org_id is required")
		return
	}
	var role string
	if err := h.Pool.QueryRow(r.Context(),
		`SELECT m.role FROM core.memberships m JOIN core.orgs o ON o.id = m.org_id
		 WHERE m.org_id::text = $1 AND m.user_id::text = $2`, req.OrgID, claims.Subject).Scan(&role); err != nil {
		writeError(w, http.StatusForbidden, "you're not in that business")
		return
	}
	token, err := h.Issuer.issue(claims.Subject, req.OrgID, role, claims.Email, claims.Sid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not issue token")
		return
	}
	writeJSON(w, http.StatusOK, authResponse{Token: token, OrgID: req.OrgID, Role: role, Email: claims.Email})
}

// TillSession (POST /auth/till-session): the signed-in owner or admin
// opens the till on their own device without signing in again (first-run
// finding, 2026-12-22). It is a separate device session, so clocking out
// at the till never signs them out of Friday. The role is read from the
// database; till, assistant and supplier tokens (Via) get nothing.
func (h *Handlers) TillSession(w http.ResponseWriter, r *http.Request) {
	claims, ok := FromContext(r.Context())
	if !ok || claims.Via != "" {
		writeError(w, http.StatusUnauthorized, "sign in again")
		return
	}
	var role string
	if err := h.Pool.QueryRow(r.Context(),
		`SELECT role FROM core.memberships WHERE org_id::text = $1 AND user_id::text = $2`,
		claims.OrgID, claims.Subject).Scan(&role); err != nil || (role != "owner" && role != "admin") {
		writeError(w, http.StatusForbidden, "only an owner or admin opens the till this way; clock in instead")
		return
	}
	token, err := h.Issuer.IssueFor(r, claims.Subject, claims.OrgID, role, claims.Email)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not issue token")
		return
	}
	writeJSON(w, http.StatusCreated, authResponse{Token: token, OrgID: claims.OrgID, Role: role, Email: claims.Email})
}
