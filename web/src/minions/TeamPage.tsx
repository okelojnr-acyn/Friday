import { TeamSales } from "./TeamSales";
import { SendAnnouncements } from "./Announcements";
import { WhosIn } from "./WhosIn";
import { CoverCard } from "./CoverCard";
import { WaitingTimeOff } from "./TimeOff";
import { useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { formatMoney } from "../lib/orgSettings";
import { claimReceiptBlob, fetchClaimsWaitingForMe, type ExpenseClaim } from "../lib/minions";
import { ClaimDecision } from "../apps/minions/ClaimActions";
import { GiveTask } from "./GiveTask";
import { OpenTrips, WaitingRequests } from "./SpendRequests";

interface TeamTask {
  id: string;
  status: string;
  assignee_user_id?: string;
  due_at: string | null;
}

interface TeamMember {
  id: string;
  user_id: string;
  name: string;
  email: string;
  department: string;
  status: string;
}

/** Team (team leaders and managers): claims waiting for my decision, each
 * with its receipt on the card, and who's on my team. The server decides
 * what's mine (routing up the reporting line, my limit); refusals say who can. */
export function TeamPage() {
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [tasks, setTasks] = useState<TeamTask[]>([]);

  function load() {
    api
      .get<TeamMember[]>("/api/minions/employees")
      .then(setTeam)
      .catch(() => {});
    api
      .get<TeamTask[]>("/api/projects/tasks")
      .then(setTasks)
      .catch(() => {});
  }
  useEffect(load, []);

  return (
    <div className="page minions-page">
      <h1 className="page-title">Team</h1>
      <WhosIn />
      <TeamSales />
      <SendAnnouncements />
      <WaitingForYou />

      <section aria-label="Give a task">
        <h2 className="minions-group">Give a task</h2>
        <GiveTask
          people={team.filter((t) => t.user_id && t.status !== "terminated").map((t) => ({ user_id: t.user_id, name: t.name }))}
          onGiven={load}
        />
      </section>

      <section aria-label="My team">
        <h2 className="minions-group">My team</h2>
        {team.length === 0 ? (
          <p className="field-label">Nobody reports to you yet. An owner or admin sets that in People.</p>
        ) : (
          <ul className="minions-rows">
            {team.map((t) => (
              <li key={t.id} className="minions-row">
                <div className="minions-row-main">
                  <span className="minions-row-title">{t.name}</span>
                  <span className="field-label">{t.department || t.email}</span>
                </div>
                <TaskCounts tasks={tasks.filter((k) => k.assignee_user_id && k.assignee_user_id === t.user_id)} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Everything waiting for my decision: claims (with their receipts),
 * spend and trip requests, trips to pay out or settle, advances and time
 * off. The server decides what's mine (my reporting line, my limit; owners
 * and admins see what nobody else can approve). In the staff app's Team
 * page and in People > Approvals. */
export function WaitingForYou() {
  const [claims, setClaims] = useState<ExpenseClaim[] | null>(null);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [error, setError] = useState<string | null>(null);

  function load() {
    fetchClaimsWaitingForMe()
      .then(setClaims)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load the claims"));
    api
      .get<TeamMember[]>("/api/minions/employees")
      .then(setTeam)
      .catch(() => {});
  }
  useEffect(load, []);
  const nameOf = (employeeId: string) => team.find((t) => t.id === employeeId)?.name ?? "Someone";

  return (
    <>
      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}

      <section aria-label="Waiting for you">
        <h2 className="minions-group">Waiting for you</h2>
        {claims === null && !error ? <div className="spinner">Loading…</div> : null}
        {claims && claims.length === 0 ? (
          <div className="minions-empty">
            <p className="minions-empty-title">Nothing to decide</p>
            <p className="field-label">
              Claims, advances, trips and time off from the people you look after show up here, and on Telegram if you've linked Guss.
            </p>
          </div>
        ) : null}
        <ul className="minions-cardlist">
          {(claims ?? []).map((c) => (
            <li key={c.id} className="minions-decide">
              <ReceiptThumb claim={c} />
              <div className="minions-decide-main">
                <p className="minions-decide-amount">{formatMoney(c.amount_cents, { currency: c.currency })}</p>
                <p className="minions-row-title">{c.description}</p>
                <p className="field-label">
                  For {c.for_kind && c.for_kind !== "daily" ? `${c.for_kind}: ${c.for_label}` : "daily running"}
                  {c.category ? `, ${c.category}` : ""}
                  {!c.receipt_sha && c.no_receipt_reason ? `. No receipt: ${c.no_receipt_reason}` : ""}
                </p>
                {c.flag ? (
                  <p className="field-label minions-flag">
                    {c.flag[0].toUpperCase() + c.flag.slice(1)}
                    {c.emergency_reason ? `: ${c.emergency_reason}` : ""}
                  </p>
                ) : null}
                <p className="field-label">
                  {nameOf(c.employee_id)}, {c.reimburse === false ? (c.paid_from === "petty_cash" ? "paid from petty cash" : "the business paid") : "wants it paid back"},{" "}
                  {new Date(c.submitted_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
                </p>
                <ClaimDecision claim={c} onDone={load} />
              </div>
            </li>
          ))}
        </ul>
      </section>

      <CoverCard />
      <WaitingRequests />
      <OpenTrips />
      <WaitingAdvances />
      <WaitingTimeOff
        Decision={({ item, onDone }) => <ClaimDecision claim={item} onDone={onDone} base="/api/minions/time_off" />}
      />
    </>
  );
}

/** The receipt right on the card, so deciding needs no extra tap; tap to
 * see it full size. */
function ReceiptThumb({ claim }: { claim: ExpenseClaim }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!claim.receipt_sha) return;
    let made = "";
    claimReceiptBlob(claim.id)
      .then((b) => setUrl((made = URL.createObjectURL(b))))
      .catch(() => {});
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [claim.id, claim.receipt_sha]);
  if (!claim.receipt_sha) return <div className="minions-thumb empty">No receipt</div>;
  if (!url) return <div className="minions-thumb empty">Loading…</div>;
  return (
    <a className="minions-thumb" href={url} target="_blank" rel="noreferrer" title="Open the receipt full size">
      <img src={url} alt={`Receipt for ${claim.description}`} />
    </a>
  );
}

/** A person's open tasks, and how many are overdue. */
function TaskCounts({ tasks }: { tasks: TeamTask[] }) {
  const open = tasks.filter((t) => t.status !== "done");
  const late = open.filter((t) => t.due_at && new Date(t.due_at).getTime() < Date.now()).length;
  if (!open.length) return <span className="field-label">No open tasks</span>;
  return (
    <span className={`field-label${late ? " minions-flag" : ""}`}>
      {open.length} open{late ? `, ${late} overdue` : ""}
    </span>
  );
}

interface WaitingAdvance {
  id: string;
  employee_id: string;
  amount_cents: number;
  currency: string;
  months: number;
  description: string;
}

/** Advances waiting for my decision (an older Minions has none). */
function WaitingAdvances() {
  const [list, setList] = useState<WaitingAdvance[]>([]);
  const load = () => {
    api
      .get<WaitingAdvance[]>("/api/minions/salary_advances?waiting=true")
      .then(setList)
      .catch(() => setList([]));
  };
  useEffect(load, []);
  if (!list.length) return null;
  return (
    <section aria-label="Advances waiting for you">
      <h2 className="minions-group">Advances waiting for you</h2>
      <ul className="minions-cardlist">
        {list.map((a) => (
          <li key={a.id} className="minions-parcel">
            <p className="minions-decide-amount">{formatMoney(a.amount_cents, { currency: a.currency })}</p>
            <p className="field-label">
              Paid back over {a.months} {a.months === 1 ? "pay" : "pays"}
              {a.description ? `, for ${a.description}` : ""}
            </p>
            <ClaimDecision claim={a} onDone={load} base="/api/minions/salary_advances" />
          </li>
        ))}
      </ul>
    </section>
  );
}
