import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { AppMark, hasAppMark } from "../ui/AppMark";
import { Icon } from "../ui/Icon";
import { APP_ICONS } from "../ui/AppTile";
import { appHome, useHomeApps } from "./DashboardPage";

const KEY = "friday.appRail";
const stored = () => {
  try {
    return localStorage.getItem(KEY) === "open";
  } catch {
    return false;
  }
};
const store = (open: boolean) => {
  try {
    localStorage.setItem(KEY, open ? "open" : "closed");
  } catch {
    // private mode: it just won't be remembered
  }
};

/** The quick app switcher (owner, 2026-11-28): a slim tab on the far left
 * edge, under the Friday mark, that opens into a column of the person's
 * apps. Hover peeks; a click (or Enter) keeps it open and is remembered on
 * this device. Escape, a click elsewhere or moving to another page closes
 * it. Desktop only: a phone has the home screen one tap away. */
export function AppRail({ current }: { current: string }) {
  const { shown } = useHomeApps();
  const [open, setOpen] = useState(stored);
  const [peek, setPeek] = useState(false);
  const box = useRef<HTMLElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  const seen = useRef(pathname);

  const close = () => {
    setOpen(false);
    setPeek(false);
    store(false);
  };
  // Moving to another page closes it (the first render restores instead).
  useEffect(() => {
    if (seen.current === pathname) return;
    seen.current = pathname;
    close();
  }, [pathname]);
  const expanded = open || peek;
  useEffect(() => {
    if (!expanded) return;
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const inside = box.current?.contains(document.activeElement);
      close();
      if (inside) handle.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [expanded]);

  if (!shown?.length) return null;
  const apps = [{ name: "store", label: "My Store", to: "/store" }, ...shown.map((a) => ({ name: a.name, label: APP_ICONS[a.name]?.label ?? a.label, to: appHome(a.name) }))];

  return (
    <nav
      ref={box}
      className={`app-rail${expanded ? " app-rail-open" : ""}`}
      aria-label="Switch app"
      onMouseEnter={() => setPeek(true)}
      onMouseLeave={() => setPeek(false)}
    >
      <button
        ref={handle}
        type="button"
        className="app-rail-handle"
        aria-expanded={expanded}
        aria-controls="app-rail-list"
        aria-label="Switch app"
        title="Switch app"
        onClick={() => {
          // A click while hover-peeking keeps it open rather than shutting it.
          const next = !open;
          setOpen(next);
          if (!next) setPeek(false);
          store(next);
        }}
      />
      <ul className="app-rail-list" id="app-rail-list">
        {apps.map((a) => (
          <li key={a.name}>
            <Link
              to={a.to}
              className="app-rail-item"
              aria-label={a.label}
              title={a.label}
              aria-current={a.name === current ? "page" : undefined}
              style={{ ["--tile" as string]: APP_ICONS[a.name]?.color }}
            >
              {hasAppMark(a.name) ? <AppMark app={a.name} size={18} /> : <Icon name="app-window" size={16} />}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
