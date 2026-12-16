import type { ReactNode } from "react";
import { FridayMark } from "./FridayMark";

/** The sign-in pages' frame (Log in, Create your business, Join): the
 * Friday mark and name above a centred card, and what Friday is, so a
 * first visit knows where it is. `note` sits above the card (the till
 * says which bill is waiting). */
export function AuthShell({ title, lead, note, children }: { title: string; lead?: string; note?: ReactNode; children: ReactNode }) {
  return (
    <main className="auth-shell">
      <div className="auth-brand">
        <FridayMark size={28} />
        <span>Friday</span>
      </div>
      {note ? <div className="auth-note" role="status">{note}</div> : null}
      <section className="card auth-card" aria-labelledby="auth-title">
        <h1 id="auth-title" className="auth-title">{title}</h1>
        {lead ? <p className="auth-lead">{lead}</p> : null}
        {children}
      </section>
      <p className="auth-foot">Sales, stock, books and staff for your business. Runs on Friday Host.</p>
    </main>
  );
}
