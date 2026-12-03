import { useEffect, useMemo, useState } from "react";
import { ApiError } from "../../lib/api";
import { getIntegration, setIntegration } from "../../lib/integrations";
import { apiReady } from "../../shell/integrations";
import {
  DEPOSIT_CATEGORIES,
  bookDeposit,
  fetchIncoming,
  fetchRates,
  fetchTransactions,
  fetchWalletNetworks,
  fetchWalletProvider,
  fetchWallets,
  refreshTransactionStatus,
  refreshWallets,
  payoutState,
  type Rates,
  type DepositCategory,
  type IncomingDeposit,
  type Transaction,
  type Wallet,
  type WalletNetwork,
} from "../../lib/web3";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Checkbox, Input } from "../../ui/Field";
import { Icon } from "../../ui/Icon";
import { NetworkIcon, TokenIcon, byNetworkPriority, networkName, tokenName } from "./NetworkIcon";
import { PayManyModal, ReceiveModal, SendModal } from "./TreasuryActions";

// Where the owner turns automatic payouts on and sets the limits.
const FLOW_BUSINESS_PAYOUTS_URL = "https://business.truebell.io/api-keys/manage";
const DOLLAR_COINS = ["USDC", "USDT", "PYUSD"];
const HIDE_KEY = "friday.web3.hideBalance";

const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
const money = (n: number, digits = 2) => n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const when = (iso: string) => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

/** Treasury, laid out like MetaMask and Flow's own app: one balance and four
 * actions on top, then Assets and Activity as tabs, with the explanations
 * folded away at the bottom. The business's own Flow wallet, through Flow's
 * Business API; the raw lists stay at /web3/wallet and /web3/transaction. */
export function TreasuryPage() {
  // Which wallet the Treasury uses: Flow, or the legacy Acyn Wallet.
  const [provider, setProvider] = useState<"flow" | "acyn_wallet" | null | undefined>(undefined);
  const connected = provider === undefined ? null : provider !== null;
  const isFlow = provider === "flow";
  const [apiKey, setApiKey] = useState("");
  const [connecting, setConnecting] = useState(false);

  const [wallets, setWallets] = useState<Wallet[] | null>(null);
  const [networks, setNetworks] = useState<WalletNetwork[]>([]);
  const [rates, setRates] = useState<{ rates: Rates; usdKes: number | null }>({ rates: {}, usdKes: null });
  const [transactions, setTransactions] = useState<Transaction[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<"receive" | "send" | "many" | null>(null);
  const [tab, setTab] = useState<"assets" | "activity">("assets");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [checking, setChecking] = useState(false);
  // Money that arrived on its own, waiting to be booked (Flow only).
  const [incoming, setIncoming] = useState<IncomingDeposit[]>([]);
  const [sortAs, setSortAs] = useState<Record<string, DepositCategory>>({});
  const [booking, setBooking] = useState<string | null>(null);
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(HIDE_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    fetchWalletProvider()
      .then((r) => setProvider(r.provider))
      .catch((err) => {
        // An older Web3 app (no /wallets/provider) only knows Acyn Wallet.
        if (!(err instanceof ApiError && err.status === 404)) return setProvider(null);
        getIntegration("acyn_wallet")
          .then((cred) => setProvider(cred.connected ? "acyn_wallet" : null))
          .catch(() => setProvider(null));
      });
    fetchWallets().then(setWallets).catch(() => setWallets([]));
    fetchTransactions().then(setTransactions).catch(() => setTransactions([]));
  }, []);

  useEffect(() => {
    if (!connected) return;
    // Older Web3 apps lack these: the page falls back to cached balances, no KES line.
    fetchWalletNetworks().then(setNetworks).catch(() => setNetworks([]));
    fetchRates().then(setRates).catch(() => undefined);
    fetchIncoming().then(setIncoming).catch(() => setIncoming([]));
  }, [connected]);

  async function book(d: IncomingDeposit) {
    setBooking(d.tx_id);
    setError(null);
    try {
      const t = await bookDeposit({ tx_id: d.tx_id, network: d.network, category: sortAs[d.tx_id] ?? "sale" });
      setIncoming((cur) => cur.filter((x) => x.tx_id !== d.tx_id));
      setTransactions((cur) => [t, ...(cur ?? [])]);
      setNotice(`Booked ${d.amount} ${d.currency} as ${t.reason.toLowerCase()}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not book it");
    } finally {
      setBooking(null);
    }
  }

  function toggleHidden() {
    setHidden((h) => {
      try {
        localStorage.setItem(HIDE_KEY, h ? "0" : "1");
      } catch {
        // private window: the toggle still works for this visit
      }
      return !h;
    });
  }

  // Every network Flow lists, in Flow's priority order (Ethereum first).
  const networkList = useMemo(() => {
    const labels = new Set([...networks.map((n) => n.network), ...(wallets ?? []).map((w) => w.network)]);
    return [...labels].sort(byNetworkPriority);
  }, [networks, wallets]);

  // Coin first, as in MetaMask: each coin's total across networks, zero
  // balances left out, the biggest dollar value first.
  const assets = useMemo(() => {
    const by = new Map<string, { symbol: string; total: number; rows: Wallet[] }>();
    for (const w of wallets ?? []) {
      const amount = Number(w.balance) || 0;
      if (amount <= 0) continue;
      const a = by.get(w.currency) ?? { symbol: w.currency, total: 0, rows: [] };
      a.total += amount;
      a.rows.push(w);
      by.set(w.currency, a);
    }
    const usd = (a: { symbol: string; total: number }) => a.total * (rates.rates[a.symbol]?.usd ?? (DOLLAR_COINS.includes(a.symbol) ? 1 : 0));
    return [...by.values()]
      .map((a) => ({ ...a, usd: usd(a), rows: a.rows.sort((x, y) => byNetworkPriority(x.network, y.network)) }))
      .sort((x, y) => y.usd - x.usd);
  }, [wallets, rates]);

  // Dollar stablecoins only: adding EURC to dollars would be a made-up number.
  const dollars = assets.filter((a) => DOLLAR_COINS.includes(a.symbol)).reduce((s, a) => s + a.total, 0);
  const kes = rates.usdKes ? dollars * rates.usdKes : null;
  const veil = (text: string) => (hidden ? "••••" : text);

  async function connect() {
    if (!apiKey.trim()) return;
    setConnecting(true);
    setError(null);
    try {
      if (!(await apiReady("/api/web3/wallets/provider"))) {
        setError("Press Update in Friday Host to use Flow.");
        return;
      }
      await setIntegration("flow", { api_key: apiKey.trim() });
      setProvider("flow");
      setApiKey("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not connect Flow");
    } finally {
      setConnecting(false);
    }
  }

  async function doRefresh() {
    setRefreshing(true);
    setError(null);
    try {
      setWallets(await refreshWallets());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not refresh balances");
    } finally {
      setRefreshing(false);
    }
  }

  async function checkOne(id: string) {
    try {
      const updated = await refreshTransactionStatus(id);
      setTransactions((cur) => (cur ?? []).map((t) => (t.id === id ? updated : t)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not check the status");
    }
  }

  // Bulk: ask Flow about every picked payout, one at a time (kind to Flow).
  async function checkPicked() {
    setChecking(true);
    setError(null);
    let failed = 0;
    for (const id of picked) {
      try {
        const updated = await refreshTransactionStatus(id);
        setTransactions((cur) => (cur ?? []).map((t) => (t.id === id ? updated : t)));
      } catch {
        failed++;
      }
    }
    setChecking(false);
    setNotice(failed ? `Checked ${picked.size - failed}; ${failed} could not be checked.` : `Checked ${picked.size}.`);
    setPicked(new Set());
    setSelecting(false);
  }

  function exportCsv() {
    const rows = (transactions ?? []).filter((t) => picked.size === 0 || picked.has(t.id));
    const csv = [
      ["date", "status", "amount", "currency", "network", "to", "what for"],
      ...rows.map((t) => [t.created_at, payoutState(t.status).label, t.amount, t.currency, networkName(t.network), t.to_address, t.reason]),
    ]
      .map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "flow-payouts.csv" });
    a.click();
    URL.revokeObjectURL(url);
  }

  const activity = (transactions ?? []).slice(0, 50);
  const walletName = provider === "acyn_wallet" ? "Acyn Wallet" : "Flow";

  return (
    <div className="page web3-flow">
      <div className="page-header">
        <div>
          <h1 className="page-title">Treasury</h1>
        </div>
        {connected ? (
          <Button size="sm" variant="secondary" onClick={doRefresh} disabled={refreshing}>
            {refreshing ? "Refreshing…" : "Refresh"}
          </Button>
        ) : null}
      </div>

      {error ? <div className="error-banner" style={{ marginBottom: 16 }} role="alert">{error}</div> : null}
      {notice ? <div className="flow-notice" role="status">{notice}</div> : null}

      {connected === false ? (
        <Card style={{ marginBottom: 16 }}>
          <h2 className="flow-card-title">Connect Flow</h2>
          <p className="flow-muted-text">
            Flow is your business&apos;s digital dollar wallet. In Flow Business, open API keys, claim your key and paste it
            here. Friday then shows your balances, gives you an address to get paid on every network, and sends payouts
            from your wallet.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Input
              aria-label="Flow Business API key"
              name="flow_api_key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="pk_live_…"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              style={{ flex: "1 1 220px" }}
            />
            <Button variant="primary" onClick={connect} disabled={connecting}>
              {connecting ? "Connecting…" : "Connect"}
            </Button>
          </div>
        </Card>
      ) : null}

      {connected ? (
        <>
          <section className="flow-hero" aria-label="Wallet balance">
            <div className="flow-hero-top">
              <span className="flow-hero-label">Digital dollars in {walletName}</span>
              <button type="button" className="flow-eye" onClick={toggleHidden} aria-pressed={hidden}>
                {hidden ? "Show balance" : "Hide balance"}
              </button>
            </div>
            <div className="flow-hero-total">{wallets === null ? "…" : veil(`$${money(dollars)}`)}</div>
            <div className="flow-hero-sub">{kes !== null ? veil(`≈ KES ${money(kes, 0)}`) : "USDC, USDT and PYUSD"}</div>
            <div className="flow-actions" role="group" aria-label="Wallet actions">
              <button type="button" onClick={() => setOpen("receive")}>
                <span className="flow-action-icon">
                  <Icon name="arrow-up-right" size={18} />
                </span>
                Receive
              </button>
              <button type="button" onClick={() => setOpen("send")} disabled={!assets.length}>
                <span className="flow-action-icon">
                  <Icon name="send" size={18} />
                </span>
                Send
              </button>
              <button type="button" onClick={() => setOpen("many")} disabled={!assets.length}>
                <span className="flow-action-icon">
                  <Icon name="users" size={18} />
                </span>
                Pay many
              </button>
              <button type="button" disabled title="Cash out to M-Pesa or a bank: coming soon">
                <span className="flow-action-icon">
                  <Icon name="credit-card" size={18} />
                </span>
                Cash out
                <span className="flow-soon">Soon</span>
              </button>
            </div>
          </section>

          <Card className="flow-panel">
            <div className="flow-panel-head">
              <div className="flow-tabs" role="tablist" aria-label="Wallet">
                <button role="tab" aria-selected={tab === "assets"} className={tab === "assets" ? "is-on" : ""} onClick={() => setTab("assets")}>
                  Assets
                </button>
                <button role="tab" aria-selected={tab === "activity"} className={tab === "activity" ? "is-on" : ""} onClick={() => setTab("activity")}>
                  Activity
                  {incoming.length ? (
                    <span className="flow-count" aria-label={`${incoming.length} to sort`}>
                      {incoming.length}
                    </span>
                  ) : null}
                </button>
              </div>
              {tab === "activity" && activity.length ? (
                <div className="flow-panel-tools">
                  {selecting ? (
                    <>
                      <Button size="sm" variant="secondary" onClick={checkPicked} disabled={!picked.size || checking}>
                        {checking ? "Checking…" : `Check status${picked.size ? ` (${picked.size})` : ""}`}
                      </Button>
                      <Button size="sm" variant="secondary" onClick={exportCsv} disabled={!picked.size}>
                        Export
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => (setSelecting(false), setPicked(new Set()))}>
                        Done
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button size="sm" variant="ghost" onClick={exportCsv}>
                        Export CSV
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setSelecting(true)}>
                        Select
                      </Button>
                    </>
                  )}
                </div>
              ) : null}
            </div>

            {tab === "assets" ? (
              wallets === null ? (
                <div className="flow-empty" aria-busy="true">
                  Loading balances…
                </div>
              ) : assets.length === 0 ? (
                <div className="flow-empty">
                  <p>No coins yet. Share your address to get paid in USDC.</p>
                  <Button size="sm" variant="primary" onClick={() => setOpen("receive")}>
                    Receive
                  </Button>
                </div>
              ) : (
                <ul className="flow-list">
                  {assets.map((a) => (
                    <li key={a.symbol}>
                      <button
                        type="button"
                        className="flow-row"
                        aria-expanded={expanded === a.symbol}
                        onClick={() => setExpanded((e) => (e === a.symbol ? null : a.symbol))}
                      >
                        <TokenIcon symbol={a.symbol} />
                        <span className="flow-row-main">
                          <span className="flow-row-title">{tokenName(a.symbol)}</span>
                          <span className="flow-row-sub">
                            {a.rows.length === 1 ? `on ${networkName(a.rows[0]!.network)}` : `on ${a.rows.length} networks`}
                          </span>
                        </span>
                        <span className="flow-row-end">
                          <span className="flow-row-title">{veil(`${money(a.total, a.total < 1 ? 4 : 2)} ${a.symbol}`)}</span>
                          <span className="flow-row-sub">{a.usd ? veil(`$${money(a.usd)}`) : " "}</span>
                        </span>
                        <span className="flow-chevron" aria-hidden="true">
                          {expanded === a.symbol ? "−" : "+"}
                        </span>
                      </button>
                      {expanded === a.symbol ? (
                        <ul className="flow-sublist">
                          {a.rows.map((w) => (
                            <li key={w.id}>
                              <NetworkIcon network={w.network} size={18} />
                              <span>{networkName(w.network)}</span>
                              <span className="flow-row-end">{veil(`${w.balance} ${w.currency}`)}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )
            ) : transactions === null ? (
              <div className="flow-empty" aria-busy="true">
                Loading activity…
              </div>
            ) : activity.length === 0 && incoming.length === 0 ? (
              <div className="flow-empty">
                <p>No payouts yet.</p>
                <Button size="sm" variant="primary" onClick={() => setOpen("send")} disabled={!assets.length}>
                  Send a payout
                </Button>
              </div>
            ) : (
              <>
              {incoming.length ? (
                <section className="flow-sort" aria-label="Money to sort">
                  <p className="flow-sort-head">
                    <strong>To sort ({incoming.length})</strong> Money that arrived without a sale or invoice. Say what it
                    was, so your books take it.
                  </p>
                  <ul className="flow-list">
                    {incoming.map((d) => (
                      <li key={d.tx_id}>
                        <div className="flow-row flow-row-wrap">
                          <TokenIcon symbol={d.currency} network={d.network} />
                          <span className="flow-row-main">
                            <span className="flow-row-title is-in">
                              +{d.amount} {d.currency}
                            </span>
                            <span className="flow-row-sub">
                              Received · {networkName(d.network)}
                              {d.created_at ? ` · ${when(d.created_at)}` : ""}
                            </span>
                          </span>
                          <span className="flow-sort-act">
                            <select
                              aria-label={`What +${d.amount} ${d.currency} was`}
                              value={sortAs[d.tx_id] ?? "sale"}
                              onChange={(e) => setSortAs((cur) => ({ ...cur, [d.tx_id]: e.target.value as DepositCategory }))}
                            >
                              {DEPOSIT_CATEGORIES.map((c) => (
                                <option key={c.value} value={c.value}>
                                  {c.label}
                                </option>
                              ))}
                            </select>
                            <Button size="sm" variant="primary" onClick={() => book(d)} disabled={booking === d.tx_id}>
                              {booking === d.tx_id ? "Booking…" : "Book"}
                            </Button>
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <ul className="flow-list">
                {activity.map((t) => {
                  const incomingRow = t.kind === "deposit";
                  const st = incomingRow ? { label: "Booked", tone: "ok" as const } : payoutState(t.status);
                  return (
                    <li key={t.id}>
                      <div className="flow-row">
                        {selecting && !incomingRow ? (
                          <Checkbox
                            checked={picked.has(t.id)}
                            onChange={(e) =>
                              setPicked((cur) => {
                                const next = new Set(cur);
                                if (e.target.checked) next.add(t.id);
                                else next.delete(t.id);
                                return next;
                              })
                            }
                            aria-label={`Select ${t.amount} ${t.currency} to ${short(t.to_address)}`}
                          />
                        ) : null}
                        <TokenIcon symbol={t.currency} network={t.network} />
                        <span className="flow-row-main">
                          <span className="flow-row-title">{t.reason || `Sent to ${short(t.to_address)}`}</span>
                          <span className="flow-row-sub">
                            {incomingRow ? "Received · " : t.reason ? `To ${short(t.to_address)} · ` : ""}
                            {networkName(t.network)} · {when(t.created_at)}
                          </span>
                        </span>
                        <span className="flow-row-end">
                          <span className={`flow-row-title${incomingRow ? " is-in" : ""}`}>
                            {incomingRow ? "+" : "−"}
                            {t.amount} {t.currency}
                          </span>
                          <span className={`flow-state is-${st.tone}`}>
                            {st.label}
                            {st.tone === "wait" && !selecting ? (
                              <button type="button" className="flow-link" onClick={() => checkOne(t.id)}>
                                Check
                              </button>
                            ) : null}
                          </span>
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
              </>
            )}
          </Card>

          <section className="flow-learn" aria-label="How it works">
            <details>
              <summary>Automatic payouts</summary>
              <p>
                Payouts from Friday (suppliers, wages, expense claims) go out without opening Flow, inside the limits your
                owner sets once in Flow Business: a maximum per payout and per day. Anything bigger is refused, not queued.{" "}
                <a href={FLOW_BUSINESS_PAYOUTS_URL} target="_blank" rel="noreferrer">
                  Set limits in Flow Business
                </a>
              </p>
            </details>
            <details>
              <summary>
                Cash out to M-Pesa or a bank <span className="flow-soon">Coming soon</span>
              </summary>
              <p>
                Turn digital dollars into shillings on M-Pesa or in your bank account, and pay staff and suppliers in
                shillings straight from Friday. Until then, send to an exchange or wallet that pays out locally.
              </p>
            </details>
            <details>
              <summary>How money moves</summary>
              <p>
                Paystack and Pesapal take card, M-Pesa and bank payments in shillings, into your own accounts. Flow takes
                digital dollars (USDC) from anyone, anywhere: at the till, on an invoice&apos;s USDC link, or to your address.
                It lands in this wallet, not a bank.
              </p>
            </details>
            <details>
              <summary>Tax and your books</summary>
              <p>
                Sales stay in shillings, so VAT and KRA eTIMS work as for any sale (the payment shows as &quot;other&quot;).
                Coins received are booked to &quot;USDC wallet (Flow)&quot; at the day&apos;s rate; payouts from here are
                booked out of it as shop expenses, and a refused one is reversed.
              </p>
            </details>
          </section>

          {open === "receive" ? <ReceiveModal networks={networkList} isFlow={isFlow} onClose={() => setOpen(null)} /> : null}
          {open === "send" ? (
            <SendModal
              wallets={wallets ?? []}
              rates={rates.rates}
              onSent={(t) => (setTransactions((cur) => [t, ...(cur ?? [])]), setTab("activity"))}
              onClose={() => setOpen(null)}
            />
          ) : null}
          {open === "many" ? (
            <PayManyModal
              wallets={wallets ?? []}
              onDone={(r) => {
                setTransactions((cur) => [...r.results.flatMap((x) => (x.transaction ? [x.transaction] : [])), ...(cur ?? [])]);
                setTab("activity");
              }}
              onClose={() => setOpen(null)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
