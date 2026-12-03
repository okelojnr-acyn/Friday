import { useEffect, useState } from "react";
import { checkNow, connection, onConnection, type Connection } from "../lib/connection";

/** Says, in plain words, when Friday can't be reached, keeps checking by
 * itself and says when it's back (pages reload their data then: see
 * useReconnects). Offline and "Friday isn't answering" read differently,
 * because the fix is different. */
export function ConnectionBanner() {
  const [c, setC] = useState<Connection>(connection());
  const [now, setNow] = useState(Date.now());
  const [back, setBack] = useState(false);

  useEffect(
    () =>
      onConnection((next) => {
        setC((prev) => {
          if (prev.status !== "ok" && next.status === "ok") {
            setBack(true);
            setTimeout(() => setBack(false), 4000);
          }
          return next;
        });
      }),
    [],
  );
  useEffect(() => {
    if (c.status === "ok") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [c.status]);

  if (c.status === "ok" && !back) return null;
  if (c.status === "ok") {
    return (
      <div className="conn-banner is-back" role="status">
        Back online. Your page is up to date again.
      </div>
    );
  }
  const secs = c.nextCheckAt ? Math.max(0, Math.ceil((c.nextCheckAt - now) / 1000)) : 0;
  return (
    <div className="conn-banner" role="alert">
      <span className="conn-dot" aria-hidden="true" />
      <span>
        {c.status === "offline" ? (
          <>
            <strong>You&apos;re offline.</strong> Friday carries on when your internet is back.
          </>
        ) : (
          <>
            <strong>Friday isn&apos;t answering right now.</strong> It may be restarting after an update. Nothing you saved
            is lost.
          </>
        )}{" "}
        {secs > 0 ? `Checking again in ${secs}s.` : "Checking…"}
      </span>
      <button type="button" onClick={() => void checkNow()}>
        Try now
      </button>
    </div>
  );
}

/** Bumps each time Friday comes back, so a page keyed on it re-reads its data. */
export function useReconnects(): number {
  const [g, setG] = useState(connection().generation);
  useEffect(() => onConnection((c) => setG(c.generation)), []);
  return g;
}
