import { useEffect, useMemo, useState } from "react";
import { ApiError } from "../../lib/api";
import {
  bulkPayouts,
  createPaymentRequest,
  fetchPaymentRequest,
  fetchReceive,
  requestPayout,
  type BulkResult,
  type PaymentRequest,
  type Transaction,
  type Wallet,
} from "../../lib/web3";
import { Modal } from "../../ui/Modal";
import { Button } from "../../ui/Button";
import { FieldWrap, Input, Select, Textarea } from "../../ui/Field";
import { Badge, statusTone } from "../../ui/Badge";
import { NetworkIcon, networkName } from "./NetworkIcon";

// What Flow pays out and takes in; all are worth about a dollar (EURC a euro).
export const STABLECOINS = ["USDC", "USDT", "EURC", "PYUSD"];
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function errorText(err: unknown, fallback: string) {
  return err instanceof ApiError ? err.message : fallback;
}

function NetworkChips({ networks, value, onChange }: { networks: string[]; value: string; onChange: (n: string) => void }) {
  return (
    <div className="flow-chips" role="radiogroup" aria-label="Network">
      {networks.map((n) => (
        <button key={n} type="button" role="radio" aria-checked={n === value} className={n === value ? "flow-chip is-on" : "flow-chip"} onClick={() => onChange(n)}>
          <NetworkIcon network={n} size={16} /> {networkName(n)}
        </button>
      ))}
    </div>
  );
}

function Qr({ svg, label }: { svg: string; label: string }) {
  // segno's SVG from our own API, never user input.
  return <div className="flow-qr" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />;
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Receive, as in Flow: your address with a QR, or ask for an exact amount. */
export function ReceiveModal({ networks, isFlow, onClose }: { networks: string[]; isFlow: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<"address" | "amount">("address");
  const [network, setNetwork] = useState(networks[0] ?? "");
  const [addr, setAddr] = useState<{ address: string; qr_svg: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState("");

  const [coin, setCoin] = useState("USDC");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [request, setRequest] = useState<PaymentRequest | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (tab !== "address" || !network) return;
    setAddr(null);
    setError(null);
    fetchReceive(network)
      .then(setAddr)
      .catch((err) => setError(errorText(err, "Could not load the address")));
  }, [tab, network]);

  // Live: the request flips to Paid by itself once the coins arrive.
  useEffect(() => {
    if (!request || request.status !== "pending") return;
    const t = setInterval(() => {
      fetchPaymentRequest(request.id)
        .then((r) => setRequest((cur) => (cur ? { ...cur, status: r.status } : cur)))
        .catch(() => undefined);
    }, 5000);
    return () => clearInterval(t);
  }, [request?.id, request?.status]);

  async function ask() {
    if (!(Number(amount) > 0)) return setError("Enter the amount to ask for");
    setBusy(true);
    setError(null);
    try {
      setRequest(await createPaymentRequest({ network, currency: coin, amount, description: note }));
    } catch (err) {
      setError(errorText(err, "Could not create the request"));
    } finally {
      setBusy(false);
    }
  }

  async function share(text: string) {
    if (navigator.share) {
      try {
        await navigator.share({ text });
        return;
      } catch {
        // cancelled: fall back to copy
      }
    }
    if (await copyText(text)) setCopied("Copied");
  }

  const shareText = request
    ? `Please pay exactly ${request.amount} ${request.currency} on ${networkName(request.network)} to ${request.address}${note ? ` for ${note}` : ""}.`
    : "";

  return (
    <Modal title="Receive" onClose={onClose}>
      <div className="flow-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "address"} className={tab === "address" ? "is-on" : ""} onClick={() => setTab("address")}>
          Your address
        </button>
        <button
          role="tab"
          aria-selected={tab === "amount"}
          className={tab === "amount" ? "is-on" : ""}
          disabled={!isFlow}
          title={isFlow ? "" : "Needs Flow"}
          onClick={() => setTab("amount")}
        >
          Ask for an amount
        </button>
      </div>
      <NetworkChips networks={networks} value={network} onChange={(n) => (setNetwork(n), setRequest(null))} />
      {error ? <div className="error-banner" role="alert" style={{ marginTop: 12 }}>{error}</div> : null}

      {tab === "address" ? (
        addr ? (
          <div className="flow-receive">
            <Qr svg={addr.qr_svg} label={`QR code of your ${networkName(network)} address`} />
            <code className="flow-address">{addr.address}</code>
            <div style={{ display: "flex", gap: 8 }}>
              <Button size="sm" variant="secondary" onClick={async () => setCopied((await copyText(addr.address)) ? "Address copied" : "")}>
                {copied || "Copy address"}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => share(addr.address)}>
                Share
              </Button>
            </div>
            <p className="field-label">
              Anyone can pay you here from another wallet or an exchange. Only send coins on {networkName(network)}: coins
              sent on another network to this address can be lost.
            </p>
          </div>
        ) : !error ? (
          <div className="spinner">Loading…</div>
        ) : null
      ) : request ? (
        <div className="flow-receive">
          {request.status === "paid" ? (
            <div className="flow-paid" role="status">
              Paid: {request.amount} {request.currency} arrived.
            </div>
          ) : (
            <>
              {request.qr_svg ? <Qr svg={request.qr_svg} label={`QR code: pay ${request.amount} ${request.currency}`} /> : null}
              <div className="flow-big">
                {request.amount} {request.currency}
              </div>
              <p className="field-label">
                Ask them to send exactly this amount: the last digits tell Flow the payment is yours. The request stays open
                24 hours; this updates by itself.
              </p>
              <Button size="sm" variant="secondary" onClick={() => share(shareText)}>
                {copied || "Share the request"}
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className="flow-send" style={{ marginTop: 12 }}>
          <FieldWrap label="Coin">
            <Select value={coin} onChange={(e) => setCoin(e.target.value)}>
              {STABLECOINS.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </FieldWrap>
          <FieldWrap label="Amount">
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="25.00" />
          </FieldWrap>
          <FieldWrap label="What for (optional)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Invoice 1042" />
          </FieldWrap>
          <div style={{ alignSelf: "end" }}>
            <Button variant="primary" onClick={ask} disabled={busy}>
              {busy ? "Creating…" : "Create request"}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Send, in Flow's steps: who and where, how much, review, then the result. */
export function SendModal({
  networks,
  wallets,
  onSent,
  onClose,
}: {
  networks: string[];
  wallets: Wallet[];
  onSent: (t: Transaction) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [network, setNetwork] = useState(networks[0] ?? "");
  const [to, setTo] = useState("");
  const [coin, setCoin] = useState("USDC");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Transaction | null>(null);

  const balance = wallets.find((w) => w.network === network && w.currency === coin)?.balance;
  const validTo = EVM_ADDRESS.test(to.trim());

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const t = await requestPayout({ to_address: to.trim(), currency: coin, amount: amount.trim(), network, reason });
      setSent(t);
      onSent(t);
      setStep(4);
    } catch (err) {
      setError(errorText(err, "Could not send"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Send" onClose={onClose}>
      <ol className="flow-steps" aria-label="Steps">
        {["To", "Amount", "Review", "Done"].map((s, i) => (
          <li key={s} className={i + 1 === step ? "is-now" : i + 1 < step ? "is-done" : ""}>
            {s}
          </li>
        ))}
      </ol>
      {error ? <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{error}</div> : null}

      {step === 1 ? (
        <>
          <NetworkChips networks={networks} value={network} onChange={setNetwork} />
          <FieldWrap label="Their address">
            <Input
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="0x…"
              spellCheck={false}
              autoComplete="off"
              style={{ fontFamily: "monospace" }}
              aria-invalid={to !== "" && !validTo}
            />
          </FieldWrap>
          {to && !validTo ? <p className="field-label" style={{ color: "var(--danger)" }}>That doesn&apos;t look like a wallet address (0x and 40 characters).</p> : null}
          <p className="field-label">Check they use {networkName(network)}: coins sent on the wrong network can be lost.</p>
          <Button variant="primary" disabled={!validTo} onClick={() => setStep(2)}>
            Next
          </Button>
        </>
      ) : step === 2 ? (
        <>
          <div className="flow-send">
            <FieldWrap label="Coin">
              <Select value={coin} onChange={(e) => setCoin(e.target.value)}>
                {STABLECOINS.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </FieldWrap>
            <FieldWrap label={balance ? `Amount (you have ${balance})` : "Amount"}>
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </FieldWrap>
          </div>
          {balance && Number(balance) > 0 ? (
            <div style={{ display: "flex", gap: 6, margin: "8px 0" }}>
              {[
                ["25%", 0.25],
                ["50%", 0.5],
                ["Max", 1],
              ].map(([label, f]) => (
                <button key={label as string} type="button" className="flow-chip" onClick={() => setAmount(f === 1 ? balance : (Math.floor(Number(balance) * (f as number) * 100) / 100).toFixed(2))}>
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          <FieldWrap label="What for">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Supplier invoice 1042" />
          </FieldWrap>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <Button variant="ghost" onClick={() => setStep(1)}>
              Back
            </Button>
            <Button variant="primary" disabled={!(Number(amount) > 0)} onClick={() => setStep(3)}>
              Review
            </Button>
          </div>
        </>
      ) : step === 3 ? (
        <>
          <dl className="flow-review">
            <dt>To</dt>
            <dd style={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>{to.trim()}</dd>
            <dt>Network</dt>
            <dd style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <NetworkIcon network={network} size={16} /> {networkName(network)}
            </dd>
            <dt>Amount</dt>
            <dd className="flow-big" style={{ fontSize: 22 }}>
              {amount} {coin}
            </dd>
            <dt>What for</dt>
            <dd>{reason || "Payout from Friday"}</dd>
          </dl>
          <p className="field-label">
            Within your automatic payout limits it goes out at once. Over them, Flow refuses it and says why. Payments on
            chain can&apos;t be reversed.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <Button variant="ghost" onClick={() => setStep(2)}>
              Back
            </Button>
            <Button variant="primary" onClick={confirm} disabled={busy}>
              {busy ? "Sending…" : `Send ${amount} ${coin}`}
            </Button>
          </div>
        </>
      ) : sent ? (
        <div className="flow-receive">
          <div className="flow-paid" role="status">
            Sent to Flow: {sent.amount} {sent.currency}
          </div>
          <Badge tone={statusTone(sent.status)}>{sent.status}</Badge>
          <p className="field-label">It shows as confirmed in Recent activity once it is on chain.</p>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      ) : null}
    </Modal>
  );
}

type Row = { to_address: string; amount: string; reason: string; problem?: string };

/** Parses "address, amount, note" lines (or a CSV with those columns). */
export function parseRows(text: string): Row[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^address\b/i.test(l))
    .map((l) => {
      const [to = "", amt = "", ...rest] = l.split(/[,\t;]/).map((c) => c.trim());
      const row: Row = { to_address: to, amount: amt, reason: rest.join(" ").trim() };
      if (!EVM_ADDRESS.test(to)) row.problem = "Not a wallet address";
      else if (!(Number(amt) > 0)) row.problem = "Amount must be above 0";
      return row;
    });
}

/** Pay many at once (suppliers, staff): paste or upload, check, send. */
export function PayManyModal({ networks, onDone, onClose }: { networks: string[]; onDone: (r: BulkResult) => void; onClose: () => void }) {
  const [network, setNetwork] = useState(networks[0] ?? "");
  const [coin, setCoin] = useState("USDC");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);
  const rows = useMemo(() => parseRows(text), [text]);
  const good = rows.filter((r) => !r.problem);
  const total = good.reduce((s, r) => s + Number(r.amount), 0);

  async function upload(file: File | undefined) {
    if (file) setText(await file.text());
  }

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const r = await bulkPayouts({ network, currency: coin, rows: good.map(({ to_address, amount, reason }) => ({ to_address, amount, reason })) });
      setResult(r);
      onDone(r);
    } catch (err) {
      setError(errorText(err, "Could not send the payouts"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Pay many" onClose={onClose} wide>
      {error ? <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{error}</div> : null}
      {result ? (
        <>
          <p className="flow-paid" role="status">
            {result.sent} sent{result.failed ? `, ${result.failed} refused` : ""}.
          </p>
          <table className="flow-table">
            <tbody>
              {result.results.map((r) => (
                <tr key={r.row}>
                  <td style={{ fontFamily: "monospace" }}>{good[r.row]?.to_address.slice(0, 10)}…</td>
                  <td>
                    {good[r.row]?.amount} {coin}
                  </td>
                  <td>{r.ok ? <Badge tone="success">Sent</Badge> : <span style={{ color: "var(--danger)" }}>{r.error}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      ) : (
        <>
          <NetworkChips networks={networks} value={network} onChange={setNetwork} />
          <div className="flow-send" style={{ marginTop: 10 }}>
            <FieldWrap label="Coin">
              <Select value={coin} onChange={(e) => setCoin(e.target.value)}>
                {STABLECOINS.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </FieldWrap>
            <FieldWrap label="Or upload a CSV">
              <Input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => upload(e.target.files?.[0])} />
            </FieldWrap>
          </div>
          <FieldWrap label="One payout per line: address, amount, what for">
            <Textarea
              rows={6}
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              placeholder={"0x1234…abcd, 120, Supplier invoice 1042\n0x9876…ef01, 45.50, November wages"}
              style={{ fontFamily: "monospace" }}
            />
          </FieldWrap>
          {rows.length ? (
            <table className="flow-table" aria-label="Payouts to send">
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={r.problem ? "is-bad" : ""}>
                    <td style={{ fontFamily: "monospace" }}>{r.to_address ? `${r.to_address.slice(0, 10)}…` : "—"}</td>
                    <td>
                      {r.amount} {coin}
                    </td>
                    <td>{r.problem ?? r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <p className="field-label">
            Up to 50 at a time, on {networkName(network)}. Each one goes out on its own within your automatic payout limits;
            one refused row never stops the rest.
          </p>
          <Button variant="primary" disabled={!good.length || good.length > 50 || busy} onClick={send}>
            {busy ? "Sending…" : `Send ${good.length} payout${good.length === 1 ? "" : "s"} · ${total.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${coin}`}
          </Button>
        </>
      )}
    </Modal>
  );
}
