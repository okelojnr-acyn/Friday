import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, ApiError } from "../../lib/api";
import { H, minutesSince, msg, type Ticket } from "../../lib/hospitality";
import { Button } from "../../ui/Button";
import "./hospitality.css";

const STATIONS: [string, string][] = [
  ["", "Everything"],
  ["kitchen", "Kitchen"],
  ["bar", "Bar"],
];

/** Hospitality > Kitchen: what's been sent and not made yet, oldest first.
 * Leave it open on a tablet in the kitchen or at the bar; tap Ready. */
export function KitchenPage() {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [, tick] = useState(0);
  const [params, setParams] = useSearchParams();
  const station = STATIONS.find(([s]) => s === params.get("station"))?.[0] ?? "";

  const load = useCallback(() => {
    api
      .get<Ticket[]>(`${H}/kitchen${station ? `?station=${station}` : ""}`)
      .then((t) => {
        setTickets(t);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError && err.status === 404 ? "Update Friday to use Hospitality." : msg(err)));
  }, [station]);
  useEffect(() => {
    load();
    const t = window.setInterval(() => {
      load();
      tick((n) => n + 1);
    }, 10_000);
    return () => window.clearInterval(t);
  }, [load]);

  async function ready(lineIds: string[]) {
    setBusy(lineIds.join());
    try {
      for (const id of lineIds) await api.post(`${H}/lines/${id}/ready`);
      load();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page hosp-page hosp-kitchen">
      <div className="page-header">
        <h1 className="page-title">Kitchen</h1>
        <div className="hosp-inline" role="group" aria-label="Station">
          {STATIONS.map(([s, label]) => (
            <Button key={s || "all"} size="sm" className="btn-pill" variant={station === s ? "primary" : "secondary"} aria-pressed={station === s}
              onClick={() => setParams(s ? { station: s } : {}, { replace: true })}>
              {label}
            </Button>
          ))}
        </div>
      </div>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      {tickets && tickets.length === 0 ? <p className="field-label">Nothing waiting. New orders appear here by themselves.</p> : null}
      <ul className="hosp-tickets" aria-live="polite">
        {tickets?.map((t) => {
          const wait = minutesSince(t.sent_at);
          const ids = t.lines.map((l) => l.id);
          return (
            <li key={`${t.order_id}-${t.sent_at}`} className={`hosp-ticket${wait >= 20 ? " is-late" : ""}`}>
              <div className="hosp-ticket-head">
                <strong>{t.where}</strong>
                <span className="hosp-num">{wait} min</span>
              </div>
              <ul>
                {t.lines.map((l) => (
                  <li key={l.id}>
                    <span>
                      <strong className="hosp-num">{l.quantity}×</strong> {l.name}
                      {l.note ? <em className="hosp-ticket-note">{l.note}</em> : null}
                    </span>
                    <Button size="sm" disabled={busy !== null} onClick={() => void ready([l.id])}>
                      Ready
                    </Button>
                  </li>
                ))}
              </ul>
              {ids.length > 1 ? (
                <Button variant="primary" disabled={busy !== null} onClick={() => void ready(ids)}>
                  All ready
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
