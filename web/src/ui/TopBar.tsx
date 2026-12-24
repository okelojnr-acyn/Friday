import { NotificationBell } from "./NotificationBell";
import { useDemoRoles } from "../lib/demo";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Icon } from "./Icon";
import { Avatar } from "./Avatar";
import { FridayMark } from "./FridayMark";
import { initials } from "./resource/fieldFormat";
import { api } from "../lib/api";
import { switchBusiness } from "../lib/businesses";

interface TopBarProps {
  email: string;
  role: string;
  onLogout: () => void;
}

export function TopBar({ email, role, onLogout }: TopBarProps) {
  const { pathname } = useLocation();
  // Inside an app the mark is the way back (owner, 2026-11-28): it says Home.
  const home = pathname === "/";
  return (
    <header className="topbar">
      <div className="topbar-left">
        <Link to="/" className={`topbar-brand${home ? "" : " topbar-brand-home"}`} aria-current={home ? "page" : undefined}>
          <FridayMark size={26} />
          <span translate="no">{home ? "Friday" : "Home"}</span>
        </Link>
      </div>
      <div className="topbar-right">
        <Link to="/apps" title="Apps & integrations" aria-label="Apps and integrations" className="btn btn-secondary btn-sm btn-pill">
          <Icon name="apps" size={16} />
          <span className="topbar-label">Apps & integrations</span>
        </Link>
        <Link to="/people" title="People: roles, jobs, pay, claims, invites" aria-label="People" className="btn btn-secondary btn-sm btn-pill">
          <Icon name="users" size={16} />
          <span className="topbar-label">People</span>
        </Link>
        <NotificationBell />
        <UserMenu email={email} role={role} onLogout={onLogout} />
      </div>
    </header>
  );
}

const ROLE_WORDS: Record<string, string> = { owner: "Owner", admin: "Admin", branch_manager: "Branch manager", viewer: "Viewer" };

/** The account button: initials, the email on wide screens, and a menu
 * with the less-used destinations (Business, Import, Friday Host) so the
 * bar fits a phone on one line. */
function UserMenu({ email, role, onLogout }: TopBarProps) {
  const demo = useDemoRoles(); // the demo has no Friday Host account behind it
  const [open, setOpen] = useState(false);
  // Initials from the person's name ("Amina Otieno" -> AO), not the email's
  // first letters ("okothchris18" -> OK); the email until the name loads.
  const [name, setName] = useState("");
  useEffect(() => {
    api.get<{ full_name?: string }>("/auth/me").then((me) => setName(me.full_name?.trim() ?? "")).catch(() => undefined);
  }, [email]);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();

  useEffect(() => setOpen(false), [pathname]);
  // Close on a tap outside, or Escape (focus back on the button).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Other businesses this person belongs to (kernel GET /auth/orgs).
  const [orgs, setOrgs] = useState<{ org_id: string; name: string; role: string; current: boolean }[]>([]);
  const [switching, setSwitching] = useState(false);
  useEffect(() => {
    if (open) api.get<typeof orgs>("/auth/orgs").then(setOrgs).catch(() => setOrgs([]));
  }, [open]);
  const switchTo = async (orgId: string) => {
    setSwitching(true);
    try {
      await switchBusiness(orgId, "/"); // a clean start: every screen re-reads for the other business
    } catch {
      setSwitching(false);
    }
  };

  const admin = role === "owner" || role === "admin";
  return (
    <div className="user-menu" ref={box}>
      <button
        ref={button}
        type="button"
        className="topbar-user"
        aria-expanded={open}
        aria-controls="user-menu-panel"
        aria-label={`Your account, ${email}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar label={initials(name || email)} title={name || email} size={30} />
        <span className="topbar-email">{email}</span>
        <Icon name="chevron-down" size={14} />
      </button>
      {open ? (
        <div className="user-menu-panel" id="user-menu-panel">
          <div className="user-menu-head">
            <strong>{email}</strong>
            <span>{ROLE_WORDS[role] ?? role}</span>
          </div>
          {orgs.length > 1 ? (
            <div role="group" aria-label="Switch business">
              {orgs.map((o) => (
                <button
                  key={o.org_id}
                  type="button"
                  className="user-menu-item"
                  disabled={o.current || switching}
                  aria-current={o.current ? "true" : undefined}
                  onClick={() => switchTo(o.org_id)}
                >
                  <Icon name="apps" size={16} />
                  {o.name}
                  {o.current ? " (here)" : ""}
                </button>
              ))}
            </div>
          ) : null}
          <Link to="/account" className="user-menu-item">
            <Icon name="key" size={16} />
            Your account: passkeys & devices
          </Link>
          <Link to="/settings/business" className="user-menu-item">
            <Icon name="calculator" size={16} />
            Business settings
          </Link>
          {admin ? (
            <Link to="/settings/import" className="user-menu-item">
              <Icon name="upload" size={16} />
              Import data
            </Link>
          ) : null}
          {demo ? null : (
            <a href="https://fridayhost.dev/app" className="user-menu-item">
              <Icon name="arrow-up-right" size={16} />
              Friday Host dashboard
            </a>
          )}
          <button type="button" className="user-menu-item" onClick={onLogout}>
            <Icon name="logout" size={16} />
            Log out
          </button>
        </div>
      ) : null}
    </div>
  );
}
