package access

import (
	"bytes"
	"os"
	"strings"
	"testing"
)

func TestScopeFollowsRolesAndPermissions(t *testing.T) {
	cases := []struct {
		rule, role string
		perms      []string
		want       string
	}{
		{"pos.sell", "member", nil, ""},
		{"pos.sell", "member", []string{"cashier"}, "loc"},
		{"pos.sell", "team_leader", []string{"warehouse"}, ""},
		{"pos.sell", "branch_manager", nil, "loc"},
		{"pos.sell", "owner", nil, "all"},
		{"pos.sell", "viewer", nil, ""},
		{"sales.read", "member", nil, "own"},
		{"sales.read", "team_leader", nil, "team"},
		{"sales.read", "viewer", nil, "all"},
		{"stock.read", "member", []string{"warehouse"}, "loc"},
		{"stock.read", "member", []string{"logistics"}, ""},
		// Parcels (owner, 2026-12-24): drivers their own; warehouse staff the parcels at their store.
		{"deliveries.write", "member", []string{"logistics"}, "own"},
		{"deliveries.write", "member", []string{"warehouse"}, "loc"},
		{"deliveries.write", "member", []string{"cashier"}, ""},
		{"deliveries.read", "member", []string{"warehouse", "logistics"}, "loc"},
		{"pay.read", "admin", nil, "all"}, // admins hold every permission
		{"pay.read", "branch_manager", nil, "own"},
		{"pay.write", "branch_manager", nil, ""},
		{"books.read", "viewer", nil, ""},
		{"books.read", "viewer", []string{"accounting"}, "all"},
		{"host.manage", "admin", nil, ""},
		{"no.such.rule", "owner", nil, ""},
	}
	// Least privilege by job (owner, 2026-12-16): HR and bookkeeping
	// without an all-powerful admin; everyone else keeps their own.
	cases = append(cases, []struct {
		rule, role string
		perms      []string
		want       string
	}{
		{"pay.read", "member", nil, "own"},
		{"pay.read", "member", []string{"hr"}, "all"},
		{"pay.write", "member", []string{"hr"}, "all"},
		{"pay.write", "member", []string{"accounting"}, ""},
		{"staff.read", "member", []string{"hr"}, "all"},
		{"books.write", "member", []string{"accounting"}, "all"},
		{"books.read", "member", []string{"hr"}, ""},
		{"sales.read", "member", []string{"cashier"}, "own"},
		{"sales.read", "member", []string{"accounting"}, "all"},
		{"purchasing.read", "member", []string{"purchasing"}, "loc"},
		{"purchasing.read", "member", []string{"accounting"}, "all"},
		{"settings.write", "member", []string{"hr", "accounting"}, ""},
	}...)
	for _, c := range cases {
		if got := Scope(c.rule, c.role, c.perms); got != c.want {
			t.Errorf("Scope(%s, %s, %v) = %q, want %q", c.rule, c.role, c.perms, got, c.want)
		}
	}
}

func TestRulesAreWellFormed(t *testing.T) {
	scopes := map[string]bool{"all": true, "loc": true, "team": true, "own": true}
	for rule, roles := range Rules {
		for role, spec := range roles {
			if !ValidRole(role) {
				t.Errorf("%s: unknown role %q", rule, role)
			}
			for _, alt := range strings.Split(spec, ",") {
				scope, need, has := strings.Cut(alt, "+")
				if !scopes[scope] {
					t.Errorf("%s/%s: unknown scope %q", rule, role, scope)
				}
				if has {
					for _, p := range strings.Split(need, "|") {
						if !ValidPerm(p) {
							t.Errorf("%s/%s: unknown permission %q", rule, role, p)
						}
					}
				}
			}
			// Viewers only read; the gateway refuses their writes anyway.
			if role == "viewer" && !strings.HasSuffix(rule, ".read") {
				t.Errorf("%s: a viewer rule that isn't a read", rule)
			}
		}
	}
	if Rank("owner") <= Rank("admin") || Rank("admin") <= Rank("branch_manager") ||
		Rank("branch_manager") <= Rank("team_leader") || Rank("team_leader") <= Rank("member") ||
		Rank("member") <= Rank("viewer") || Rank("nobody") != -1 {
		t.Error("the role ladder is out of order")
	}
}

// RoleMatrix: access.All returns exactly the rules each role may use, so
// the web can gate nav, tiles and actions on it (least privilege).
func TestRoleMatrix(t *testing.T) {
	want := map[string]map[string]string{
		"owner": {
			"pos.sell": "all", "sales.read": "all", "staff.read": "all",
			"books.write": "all", "host.manage": "all", "settings.write": "all",
		},
		"admin": {
			"pos.sell": "all", "sales.read": "all", "staff.read": "all",
			"books.write": "all", "settings.write": "all",
		},
		"viewer": {
			"sales.read": "all", "stock.read": "all", "customers.read": "all",
		},
	}
	for role, expect := range want {
		got := All(role, nil)
		for rule, wantScope := range expect {
			if got[rule] != wantScope {
				t.Errorf("All(%q, nil)[%q] = %q, want %q", role, rule, got[rule], wantScope)
			}
		}
		// admin and owner must not get owner-only rules.
		if role == "admin" && got["host.manage"] != "" {
			t.Errorf("admin must not have host.manage")
		}
		// A viewer's rules must all be read-only.
		if role == "viewer" {
			for rule := range got {
				if !strings.HasSuffix(rule, ".read") {
					t.Errorf("viewer has a non-read rule %q", rule)
				}
			}
		}
	}
}

// The Python apps read the same rules; they must never drift apart.
func TestPythonAppsHaveTheSameRules(t *testing.T) {
	py, err := os.ReadFile("../../../packages/py-common/friday_common/access_rules.json")
	if err != nil {
		t.Fatal(err)
	}
	norm := func(b []byte) []byte { return bytes.ReplaceAll(b, []byte("\r\n"), []byte("\n")) }
	if !bytes.Equal(norm(py), norm(RulesJSON)) {
		t.Fatal("kernel/internal/access/rules.json and packages/py-common/friday_common/access_rules.json differ: copy one over the other")
	}
}
