import { NotificationBell } from "../ui/NotificationBell";
import { PageErrorBoundary } from "../ui/PageErrorBoundary";
import { useEffect, useState } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation } from "react-router-dom";
import { fetchClaimsWaitingForMe } from "../lib/minions";
import { useAuth } from "../lib/auth";
import { useMyPermissions, type MyPermissions } from "../lib/permissions";
import { Icon, type IconName } from "../ui/Icon";
import { Avatar } from "../ui/Avatar";
import { initials } from "../ui/resource/fieldFormat";
import { useOrgSettings } from "../lib/orgSettings";

/** Minions' own trimmed shell -- reuses useAuth/Icon/Button/Avatar
 * unchanged, but doesn't reuse ui/TopBar: that component's nav links
 * (Apps/Members/Integrations) are admin-shell concerns Minions
 * deliberately doesn't surface. This is the one real tradeoff of
 * shipping Minions as a second entry in the same package rather than a
 * fully separate project -- admin-only code is kept out by routing, not
 * physical separation, so this layout (and the route tree in
 * MinionsApp.tsx) is what actually enforces the employee-facing scope. */
export function RequireMinionsAuth() {
  const { session, ready } = useAuth();
  if (!ready) return <div className="page spinner">Loading...</div>;
  if (!session) return <Navigate to="/login" replace />;
  return <MinionsLayout />;
}

/** The staff app's tabs (plan 12.6/12.7): a bottom bar, as phone apps
 * have it, showing only what this person can use. */
type Tab = { to: string; icon: IconName; label: string; external?: boolean };
function tabsFor(me: MyPermissions | null): Tab[] {
  const tabs: Tab[] = [{ to: "/", icon: "kanban", label: "Today" }];
  // Cashiers sell from the till, its own installable app.
  if (me?.rules["pos.sell"])
    tabs.push({
      to: "/pos.html",
      icon: "storefront",
      label: "Sell",
      external: true,
    });
  // Jobs with their own screens (HR plan 8.2): drivers, warehouse.
  if (me?.rules["deliveries.write"] || me?.rules["stock.write"] || me?.rules["crm.write"])
    tabs.push({ to: "/work", icon: me?.rules["deliveries.write"] ? "truck" : "box", label: "Work" });
  tabs.push(
    { to: "/expense-claims", icon: "receipt", label: "Claims" },
    { to: "/payroll", icon: "wallet", label: "Pay" },
  );
  if (me?.rules["claims.approve"])
    tabs.push({ to: "/team", icon: "users", label: "Team" });
  // Me gets a tab only while there's room (under five); the avatar in the
  // top bar always opens it, so a manager-cashier-driver's bar stays at six.
  if (tabs.length < 5) tabs.push({ to: "/me", icon: "user", label: "Me" });
  return tabs;
}

function MinionsLayout() {
  const { session } = useAuth();
  const me = useMyPermissions();
  const business = useOrgSettings().name;
  const waiting = useWaitingCount(Boolean(me?.rules["claims.approve"]));
  if (!session) return null;
  return (
    <div className="minions-shell">
      <header className="minions-top">
        <Link to="/" className="minions-brand">
          {business || "Friday"}
          <span className="minions-brand-sub">Staff</span>
        </Link>
        <span className="minions-top-actions">
          <NotificationBell />
        <Link to="/me" className="minions-avatar" aria-label="Me">
          <Avatar
            label={initials(session.email)}
            title={session.email}
            size={30}
          />
        </Link>
        </span>
      </header>
      <main className="minions-main">
        <PageErrorBoundary>
          <Outlet />
        </PageErrorBoundary>
      </main>
      <nav className="minions-tabs" aria-label="Minions">
        {tabsFor(me).map((t) =>
          t.external ? (
            <a key={t.to} href={t.to} className="minions-tab">
              <Icon name={t.icon} size={22} />
              <span>{t.label}</span>
            </a>
          ) : (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.to === "/"}
              className={({ isActive }) =>
                `minions-tab${isActive ? " active" : ""}`
              }
            >
              <Icon name={t.icon} size={22} />
              <span>{t.label}</span>
              {t.to === "/team" && waiting > 0 ? (
                <span className="minions-badge" aria-label={`${waiting} waiting for you`}>
                  {waiting > 9 ? "9+" : waiting}
                </span>
              ) : null}
            </NavLink>
          ),
        )}
      </nav>
    </div>
  );
}

/** How many claims wait for my decision, for the Team tab: checked on each
 * page change and when the app comes back to the front. */
function useWaitingCount(canApprove: boolean): number {
  const [count, setCount] = useState(0);
  const { pathname } = useLocation();
  useEffect(() => {
    if (!canApprove) return;
    const check = () =>
      fetchClaimsWaitingForMe()
        .then((c) => setCount(c.length))
        .catch(() => {});
    check();
    const onShow = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [canApprove, pathname]);
  return count;
}
