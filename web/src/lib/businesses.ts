import { useEffect } from "react";
import { api } from "./api";
import { loadSession, saveSession } from "./session";
import type { Session } from "./types";

/** Another business of mine with unread notices (kernel GET /me/notifications). */
export interface OtherBusiness {
  org_id: string;
  name: string;
  unread: number;
}

/** Signs in to another of my businesses and opens `to` there: a full load,
 * so every screen re-reads for that business. */
export async function switchBusiness(orgId: string, to = "/"): Promise<void> {
  const r = await api.post<{ token: string; org_id: string; role: Session["role"]; email: string }>("/auth/switch-org", {
    org_id: orgId,
  });
  saveSession({ token: r.token, orgId: r.org_id, role: r.role, email: r.email });
  window.location.assign(to);
}

/** The link without its ?org=. */
export function withoutOrg(pathname: string, search: string): string {
  const q = new URLSearchParams(search);
  q.delete("org");
  const rest = q.toString();
  return pathname + (rest ? `?${rest}` : "");
}

/** A link that names a business (?org=<id>, as Telegram notices do for
 * someone in several): opens it in that business, switching first when
 * it's another one. Not mine, or the one I'm in: the page as it is. */
export function useBusinessFromLink(): void {
  useEffect(() => {
    const { pathname, search } = window.location;
    const org = new URLSearchParams(search).get("org");
    if (!org) return;
    const clean = withoutOrg(pathname, search);
    if (org === loadSession()?.orgId) {
      window.history.replaceState(null, "", clean);
      return;
    }
    switchBusiness(org, clean).catch(() => window.history.replaceState(null, "", clean));
  }, []);
}
