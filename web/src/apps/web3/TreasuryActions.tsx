import { useEffect, useMemo, useState } from "react";
import { ApiError } from "../../lib/api";
import {
  bulkPayouts,
  createPaymentRequest,
  fetchPaymentRequest,
  fetchReceive,
  PAYOUT_CATEGORIES,
  payoutState,
  requestPayout,
  type PayoutCategory,
  type Rates,
  type BulkResult,
  type PaymentRequest,
  type Transaction,
  type Wallet,
} from "../../lib/web3";
import { Modal } from "../../ui/Modal";
import { Button } from "../../ui/Button";
import { FieldWrap, Input, Select, Textarea } from "../../ui/Field";
import { NetworkIcon, TokenIcon, networkName } from "./NetworkIcon";

// What Flow pays out and takes in; all are worth about a dollar (EURC a euro).
export const STABLECOINS = ["USDC", "USDT", "EURC", "PYUSD"];
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const EVM = new Set(["mainnet", "base", "polygon", "arbitrum", "optimism", "avalanche", "celo", "worldchain", "linea", "bsc", "stable"]);

function errorText(err: unknown, fallback: string) {
  return err instanceof ApiError ? err.message : fallback;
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

/** Where a payout can come from: each coin on each network you hold, the biggest first. */
function sources(wallets: Wallet[]) {
  return wallets
    .filter((w) => STABLECOINS.includes(w.currency) && Number(w.balance) > 0)
    .sort((a, b) => Number(b.balance) - Number(a.balance));
}
const sourceKey = (w: Wallet) => `${w.currency}@${w.network}`;

function NetworkSelect({ networks, value, onChange, label }: { networks: string[]; value: string; onChange: (n: string) => void; label: string }) {
  return (
    <FieldWrap label={label}>
      <div className="flow-select-icon">
        <NetworkIcon network={value} size={18} />
        <Select value={value} onChange={(e) => onChange(e.target.value)}>
          {networks.map((n) => (
            <option key={n} value={n}>
              {networkName(n)}
            </option>
          ))}
        </Select>
      </div>
    </FieldWrap>
  );
}

/** Receive, as in MetaMask and Flow: the QR and address first. One EVM
 * address works on every EVM network, so the network is a small choice
 * under it, there for the warning. Or ask for an exact amount. */
export function ReceiveModal({ networks, isFlow, onClose }: { networks: string[]; isFlow: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<"address" | "amount">("address");
  const [network, setNetwork] = useState(networks.includes("base") ? "base" : networks[0] ?? "");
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
    setError(null);
    fetchReceive(network)
      .then(setAddr)
      .catch((err) => (setAddr(null), setError(errorText(err, "Could not load the address"))));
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

  const evm = EVM.has(network);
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
      {error ? <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{error}</div> : null}

      {tab === "address" ? (
        <>
          <div className="flow-receive">
            {addr ? <Qr svg={addr.qr_svg} label={`QR code of your ${networkName(network)} address`} /> : <div className="flow-qr-wait" aria-busy="true" />}
            <code className="flow-address">{addr?.address ?? "…"}</code>
          </div>
          <div className="flow-actions-row">
            <Button variant="primary" disabled={!addr} onClick={async () => setCopied((await copyText(addr!.address)) ? "Address copied" : "")}>
              {copied || "Copy address"}
            </Button>
            <Button variant="secondary" disabled={!addr} onClick={() => share(addr!.address)}>
              Share
            </Button>
          </div>
          <NetworkSelect networks={networks} value={network} onChange={(n) => (setNetwork(n), setCopied(""))} label="They pay on" />
          {evm ? (
            <p className="flow-note">
              <span className="flow-net-strip" aria-hidden="true">
                {networks.filter((n) => EVM.has(n)).map((n) => (
                  <NetworkIcon key={n} network={n} size={16} />
                ))}
              </span>
              The same address works on {networks.filter((n) => EVM.has(n)).map(networkName).join(", ")}. Ask them which one
              they send on, so you know where to look.
            </p>
          ) : (
            <p className="flow-note">This address is only for {networkName(network)}: coins sent here on another network can be lost.</p>
          )}
        </>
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
              <p className="flow-note" style={{ textAlign: "center" }}>
                on {networkName(request.network)}. Ask them to send exactly this amount: the last digits tell Flow the payment
                is yours. Open for 24 hours; this updates by itself.
              </p>
              <Button variant="primary" onClick={() => share(shareText)}>
                {copied || "Share the request"}
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className="flow-form">
          <NetworkSelect networks={networks.filter((n) => EVM.has(n))} value={network} onChange={setNetwork} label="Network" />
          <div className="flow-form-row">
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
          </div>
          <FieldWrap label="What for (optional)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Invoice 1042" />
          </FieldWrap>
          <Button variant="primary" onClick={ask} disabled={busy}>
            {busy ? "Creating…" : "Create request"}
          </Button>
        </div>
      )}
    </Modal>
  );
}

/** Send, in MetaMask's order: who to, which coin and network (from what
 * you hold, the biggest first), how much, review, done. */
export function SendModal({
  wallets,
  rates,
  onSent,
  onClose,
}: {
  wallets: Wallet[];
  rates: Rates;
  onSent: (t: Transaction) => void;
  onClose: () => void;
}) {
  const options = useMemo(() => sources(wallets), [wallets]);
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [to, setTo] = useState("");
  const [from, setFrom] = useState(options[0] ? sourceKey(options[0]) : "");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [category, setCategory] = useState<PayoutCategory>("supplier");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Transaction | null>(null);

  const src = options.find((w) => sourceKey(w) === from);
  const balance = Number(src?.balance ?? 0);
  const value = Number(amount);
  const validTo = EVM_ADDRESS.test(to.trim());
  const kes = src && rates[src.currency]?.kes ? value * (rates[src.currency]!.kes as number) : null;
  const tooMuch = value > balance;

  async function paste() {
    try {
      setTo((await navigator.clipboard.readText()).trim());
    } catch {
      setError("Couldn't read the clipboard: paste the address into the box.");
    }
  }

  async function confirm() {
    if (!src) return;
    setBusy(true);
    setError(null);
    try {
      const t = await requestPayout({ to_address: to.trim(), currency: src.currency, amount: amount.trim(), network: src.network, reason, category });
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
          <li key={s} className={i + 1 === step ? "is-now" : i + 1 < step ? "is-done" : ""} aria-current={i + 1 === step ? "step" : undefined}>
            {s}
          </li>
        ))}
      </ol>
      {error ? <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{error}</div> : null}

      {step === 1 ? (
        <div className="flow-form">
          <FieldWrap label="Send to (wallet address)">
            <div className="flow-input-action">
              <Input
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="0x…"
                spellCheck={false}
                autoComplete="off"
                autoFocus
                style={{ fontFamily: "var(--font-mono, monospace)" }}
                aria-invalid={to !== "" && !validTo}
              />
              <button type="button" className="flow-link" onClick={paste}>
                Paste
              </button>
            </div>
          </FieldWrap>
          {to && !validTo ? <p className="flow-note is-bad">That isn&apos;t a wallet address (0x and 40 characters).</p> : null}
          <Button variant="primary" disabled={!validTo} onClick={() => setStep(2)}>
            Next
          </Button>
        </div>
      ) : step === 2 ? (
        <div className="flow-form">
          <FieldWrap label="From">
            <div className="flow-select-icon">
              {src ? <TokenIcon symbol={src.currency} network={src.network} size={22} /> : null}
              <Select value={from} onChange={(e) => (setFrom(e.target.value), setAmount(""))}>
                {options.map((w) => (
                  <option key={sourceKey(w)} value={sourceKey(w)}>
                    {w.currency} on {networkName(w.network)} · {w.balance} available
                  </option>
                ))}
              </Select>
            </div>
          </FieldWrap>
          <div className="flow-amount">
            <input
              inputMode="decimal"
              aria-label={`Amount in ${src?.currency ?? ""}`}
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
              placeholder="0.00"
              autoFocus
            />
            <span>{src?.currency}</span>
          </div>
          <div className="flow-amount-sub">
            {kes ? <span>≈ KES {kes.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span> : <span />}
            <span>
              {tooMuch ? <span className="is-bad">More than you have · </span> : null}
              <button type="button" className="flow-link" onClick={() => setAmount(src?.balance ?? "")}>
                Max {src?.balance}
              </button>
            </span>
          </div>
          <div className="flow-form-row">
            <FieldWrap label="It's for">
              <Select value={category} onChange={(e) => setCategory(e.target.value as PayoutCategory)}>
                {PAYOUT_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </FieldWrap>
            <FieldWrap label="Note">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Invoice 1042" />
            </FieldWrap>
          </div>
          <Button variant="primary" disabled={!(value > 0) || tooMuch} onClick={() => setStep(3)}>
            Review
          </Button>
          <Button variant="ghost" onClick={() => setStep(1)}>
            Back
          </Button>
        </div>
      ) : step === 3 && src ? (
        <div className="flow-form">
          <div className="flow-review-amount">
            <TokenIcon symbol={src.currency} network={src.network} size={40} />
            <div>
              <div className="flow-big">
                {amount} {src.currency}
              </div>
              {kes ? <div className="flow-note">≈ KES {kes.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div> : null}
            </div>
          </div>
          <dl className="flow-review">
            <dt>To</dt>
            <dd className="flow-mono">{to.trim()}</dd>
            <dt>Network</dt>
            <dd>{networkName(src.network)}</dd>
            <dt>It&apos;s for</dt>
            <dd>
              {PAYOUT_CATEGORIES.find((c) => c.value === category)?.label}
              {reason ? ` · ${reason}` : ""}
            </dd>
          </dl>
          <p className="flow-note">
            Within your automatic payout limits it goes out at once; over them, Flow refuses it and says why. Payments on chain
            can&apos;t be reversed: check the address.
          </p>
          <Button variant="primary" onClick={confirm} disabled={busy}>
            {busy ? "Sending…" : `Send ${amount} ${src.currency}`}
          </Button>
          <Button variant="ghost" onClick={() => setStep(2)}>
            Back
          </Button>
        </div>
      ) : sent ? (
        <div className="flow-receive">
          <div className="flow-paid" role="status">
            Sent to Flow: {sent.amount} {sent.currency}
          </div>
          <p className="flow-note">Status: {payoutState(sent.status).label}. It shows as Sent in Activity once it is on chain.</p>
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

const TEMPLATE = "address,amount,what for\n0x0000000000000000000000000000000000000000,120.00,Supplier invoice 1042\n";

/** Pay many at once (suppliers, staff): paste or upload, check, send. */
export function PayManyModal({ wallets, onDone, onClose }: { wallets: Wallet[]; onDone: (r: BulkResult) => void; onClose: () => void }) {
  const options = useMemo(() => sources(wallets), [wallets]);
  const [from, setFrom] = useState(options[0] ? sourceKey(options[0]) : "");
  const [category, setCategory] = useState<PayoutCategory>("supplier");
  const [text, setText] = useState("");
  const [file, setFile] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);
  const src = options.find((w) => sourceKey(w) === from);
  const rows = useMemo(() => parseRows(text), [text]);
  const good = rows.filter((r) => !r.problem);
  const total = good.reduce((s, r) => s + Number(r.amount), 0);
  const tooMuch = !!src && total > Number(src.balance);

  async function upload(f: File | undefined) {
    if (!f) return;
    setFile(f.name);
    setText(await f.text());
  }

  function template() {
    const url = URL.createObjectURL(new Blob([TEMPLATE], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: "pay-many-template.csv" }).click();
    URL.revokeObjectURL(url);
  }

  async function send() {
    if (!src) return;
    setBusy(true);
    setError(null);
    try {
      const r = await bulkPayouts({
        network: src.network,
        currency: src.currency,
        category,
        rows: good.map(({ to_address, amount, reason }) => ({ to_address, amount, reason })),
      });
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
        <div className="flow-form">
          <p className="flow-paid" role="status">
            {result.sent} sent{result.failed ? `, ${result.failed} refused` : ""}.
          </p>
          <table className="flow-table">
            <tbody>
              {result.results.map((r) => (
                <tr key={r.row}>
                  <td className="flow-mono">{good[r.row]?.to_address.slice(0, 10)}…</td>
                  <td>
                    {good[r.row]?.amount} {src?.currency}
                  </td>
                  <td>{r.ok ? "Sent to Flow" : <span className="is-bad">{r.error}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      ) : (
        <div className="flow-form">
          <FieldWrap label="Pay from">
            <div className="flow-select-icon">
              {src ? <TokenIcon symbol={src.currency} network={src.network} size={22} /> : null}
              <Select value={from} onChange={(e) => setFrom(e.target.value)}>
                {options.map((w) => (
                  <option key={sourceKey(w)} value={sourceKey(w)}>
                    {w.currency} on {networkName(w.network)} · {w.balance} available
                  </option>
                ))}
              </Select>
            </div>
          </FieldWrap>
          <FieldWrap label="They're all for">
            <Select value={category} onChange={(e) => setCategory(e.target.value as PayoutCategory)}>
              {PAYOUT_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </Select>
          </FieldWrap>
          <div className="flow-upload">
            <label className="btn btn-secondary btn-sm">
              Upload a CSV
              <input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => upload(e.target.files?.[0])} hidden />
            </label>
            <span className="flow-note">{file || "address, amount, what for"}</span>
            <button type="button" className="flow-link" onClick={template}>
              Download a template
            </button>
          </div>
          <FieldWrap label="Or paste one payout per line">
            <Textarea
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              placeholder={"0x1234…abcd, 120, Supplier invoice 1042\n0x9876…ef01, 45.50, November wages"}
              style={{ fontFamily: "var(--font-mono, monospace)" }}
            />
          </FieldWrap>
          {rows.length ? (
            <table className="flow-table" aria-label="Payouts to send">
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={r.problem ? "is-bad" : ""}>
                    <td className="flow-mono">{r.to_address ? `${r.to_address.slice(0, 10)}…` : "—"}</td>
                    <td>
                      {r.amount} {src?.currency}
                    </td>
                    <td>{r.problem ?? r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <p className="flow-note">
            Up to 50 at a time. Each one goes out on its own within your automatic payout limits; one refused row never stops
            the rest.
            {tooMuch ? <span className="is-bad"> The total is more than the {src?.balance} available.</span> : null}
          </p>
          <Button variant="primary" disabled={!src || !good.length || good.length > 50 || tooMuch || busy} onClick={send}>
            {busy
              ? "Sending…"
              : `Send ${good.length} payout${good.length === 1 ? "" : "s"} · ${total.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${src?.currency ?? ""}`}
          </Button>
        </div>
      )}
    </Modal>
  );
}

