import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, ApiError } from "../../lib/api";
import { H, minutesSince, msg, ticketText, type Ticket } from "../../lib/hospitality";
import { addDevice, connectedRoles, devicesSupported, paperCols, printTextDirect } from "../pos/devices";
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
  // The till's receipt printer (connected in this browser) prints new tickets by itself.
  const [printer, setPrinter] = useState(false);
  const [autoPrint, setAutoPrint] = useState(() => {
    try {
      return localStorage.getItem("friday.kitchen.print") === "1";
    } catch {
      return false;
    }
  });
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    void connectedRoles().then((r) => setPrinter(r.printer), () => setPrinter(false));
  }, []);
  const [params, setParams] = useSearchParams();
  const station = STATIONS.find(([s]) => s === params.get("station"))?.[0] ?? "";

  const load = useCallback(() => {
    api
      .get<Ticket[]>(`${H}/kitchen${station ? `?station=${station}` : ""}`)
      .then((t) => {
        setTickets(t);
        setError(null);
        // Tickets already waiting when the screen opened aren't printed again.
        const keys = t.map((x) => `${x.order_id}-${x.sent_at}`);
        if (seen.current && autoPrint && printer) {
          t.filter((_, i) => !seen.current!.has(keys[i])).forEach((x) => void printTextDirect(ticketText(x, paperCols())).catch(() => undefined));
        }
        seen.current = new Set([...(seen.current ?? []), ...keys]);
      })
      .catch((err) => setError(err instanceof ApiError && err.status === 404 ? "Update Friday to use Hospitality." : msg(err)));
  }, [station, autoPrint, printer]);
  useEffect(() => {
    load();
    const t = window.setInterval(() => {
      load();
      tick((n) => n + 1);
    }, 10_000);
    return () => window.clearInterval(t);
  }, [load]);

  async function print(t: Ticket) {
    try {
      if (printer && (await printTextDirect(ticketText(t, paperCols())))) return;
    } catch (err) {
      setError(msg(err));
      return;
    }
    // No ticket printer here: the browser's print, of this ticket only.
    const w = window.open("", "_blank", "width=380,height=520");
    if (!w) return setError("Allow pop-ups for Friday to print tickets.");
    const pre = w.document.createElement("pre");
    pre.style.font = "16px/1.4 monospace";
    pre.textContent = ticketText(t, 32);
    w.document.body.appendChild(pre);
    w.print();
    w.close();
  }
  function toggleAuto(on: boolean) {
    setAutoPrint(on);
    try {
      localStorage.setItem("friday.kitchen.print", on ? "1" : "0");
    } catch {
      // private mode: on for this visit only
    }
  }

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
      {devicesSupported() ? (
        <div className="hosp-inline">
          {printer ? (
            <label className="hosp-check">
              <input type="checkbox" checked={autoPrint} onChange={(e) => toggleAuto(e.target.checked)} /> Print new tickets on the ticket printer
            </label>
          ) : (
            <Button size="sm" onClick={() => void addDevice("printer").then(() => connectedRoles()).then((r) => setPrinter(r.printer), (err) => setError(msg(err)))}>
              Connect a ticket printer
            </Button>
          )}
        </div>
      ) : null}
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
              <div className="hosp-inline">
                {ids.length > 1 ? (
                  <Button variant="primary" disabled={busy !== null} onClick={() => void ready(ids)}>
                    All ready
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => void print(t)}>Print</Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
