import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../lib/api";
import { clearSession, saveSession } from "../lib/session";
import type { Session } from "../lib/types";
import { Card } from "../ui/Card";

/** Entry point for Friday Host's "Open Friday": Friday Host signs a
 * short-lived token with this kernel's own JWT_SECRET and sends the
 * browser here with it, after the `#` (so it never reaches a server log)
 * or, from an older Friday Host, in the query. The page wipes it from
 * the address bar at once and trades it at /auth/sso for this person's
 * own Friday session; the kernel lets each link trade only once. */
export function SsoLoginPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    // Once: the link is wiped below, and dev mode runs effects twice.
    if (started.current) return;
    started.current = true;
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const pick = (k: string) => hash.get(k) ?? params.get(k);
    const token = pick("token");
    const orgId = pick("org_id");
    const role = pick("role");
    const email = pick("email");
    // Out of the address bar and history before anything else.
    window.history.replaceState(null, "", window.location.pathname);
    if (!token || !orgId || !role || !email) {
      setError("This link is incomplete. Open Friday again from Friday Host.");
      return;
    }
    saveSession({ token, orgId, role: role as Session["role"], email });
    api
      .post<{ token: string; org_id: string; role: Session["role"]; email: string }>("/auth/sso")
      .then((s) => {
        saveSession({ token: s.token, orgId: s.org_id, role: s.role, email: s.email });
        navigate("/", { replace: true });
      })
      .catch((err: unknown) => {
        // A kernel without /auth/sso (before 2026-11-22) keeps the Host
        // token, as before.
        if (err instanceof ApiError && err.status === 404) {
          navigate("/", { replace: true });
          return;
        }
        clearSession();
        setError(err instanceof ApiError ? err.message : "Couldn't open Friday. Try again from Friday Host.");
      });
    // params is a new URLSearchParams instance each render; read once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!error) return null;

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-sm p-6 text-center">
        <p className="text-sm text-destructive">{error}</p>
      </Card>
    </div>
  );
}
