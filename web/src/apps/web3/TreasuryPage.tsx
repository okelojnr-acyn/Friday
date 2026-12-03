import { useEffect, useMemo, useState } from "react";
import { ApiError } from "../../lib/api";
import { getIntegration, setIntegration } from "../../lib/integrations";
import { apiReady } from "../../shell/integrations";
import {
  fetchTransactions,
  fetchWalletNetworks,
  fetchWalletProvider,
  fetchWallets,
  refreshTransactionStatus,
  refreshWallets,
  type Transaction,
  type Wallet,
  type WalletNetwork,
} from "../../lib/web3";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Checkbox, Input } from "../../ui/Field";
import { Badge, statusTone } from "../../ui/Badge";
import { Icon } from "../../ui/Icon";
import { NetworkIcon, byNetworkPriority, networkName } from "./NetworkIcon";
import { PayManyModal, ReceiveModal, SendModal } from "./TreasuryActions";

// Where the owner turns automatic payouts on and sets the limits.
const FLOW_BUSINESS_PAYOUTS_URL = "https://business.truebell.io/api-keys/manage";

/** Treasury, in Flow's colours: the business's own Flow wallet, through
 * Flow's Business API (the key the business claims in Flow Business).
 * Receive, Send and Pay many follow Flow's own app; the raw lists stay at
 * /web3/wallet and /web3/transaction. */
export function TreasuryPage() {
  // Which wallet the Treasury uses: Flow, or the legacy Acyn Wallet.
  const [provider, setProvider] = useState<"flow" | "acyn_wallet" | null | undefined>(undefined);
  const connected = provider === undefined ? null : provider !== null;
  const isFlow = provider === "flow";
  const [apiKey, setApiKey] = useState("");
  const [connecting, setConnecting] = useState(false);

  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [networks, setNetworks] = useState<WalletNetwork[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<"receive" | "send" | "many" | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [checking, setChecking] = useState(false);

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
    // An older Web3 app has no /wallets/networks: fall back to cached balances.
    if (connected) fetchWalletNetworks().then(setNetworks).catch(() => setNetworks([]));
  }, [connected]);

  // Every network Flow lists, in Flow's priority order (Ethereum first).
  const networkList = useMemo(() => {
    const labels = new Set([...networks.map((n) => n.network), ...wallets.map((w) => w.network)]);
    return [...labels].sort(byNetworkPriority);
  }, [networks, wallets]);

  const balancesByNetwork = useMemo(() => {
    const out = new Map<string, Wallet[]>();
    for (const w of wallets) out.set(w.network, [...(out.get(w.network) ?? []), w]);
    return [...out.entries()].sort(([a], [b]) => byNetworkPriority(a, b));
  }, [wallets]);

  // Dollar stablecoins only: adding EURC to dollars would be a made-up number.
  const dollars = wallets
    .filter((w) => ["USDC", "USDT", "PYUSD"].includes(w.currency.toUpperCase()))
    .reduce((sum, w) => sum + (Number(w.balance) || 0), 0);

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

  // Bulk: ask Flow about every picked payout (one at a time, kind to Flow).
  async function checkPicked() {
    setChecking(true);
    setError(null);
    let failed = 0;
    for (const id of picked) {
      try {
        const updated = await refreshTransactionStatus(id);
        setTransactions((cur) => cur.map((t) => (t.id === id ? updated : t)));
      } catch {
        failed++;
      }
    }
    setChecking(false);
    setNotice(failed ? `Checked ${picked.size - failed}; ${failed} could not be checked.` : `Checked ${picked.size}.`);
    setPicked(new Set());
  }

  function exportPicked() {
    const rows = transactions.filter((t) => picked.size === 0 || picked.has(t.id));
    const csv = [
      ["date", "kind", "status", "amount", "currency", "network", "to", "what for"],
      ...rows.map((t) => [t.created_at, t.kind, t.status, t.amount, t.currency, networkName(t.network), t.to_address, t.reason]),
    ]
      .map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "flow-payouts.csv" });
    a.click();
    URL.revokeObjectURL(url);
  }

  const recent = transactions.slice(0, 25);
  const allPicked = recent.length > 0 && recent.every((t) => picked.has(t.id));
  const walletName = provider === "acyn_wallet" ? "Acyn Wallet" : "Flow";

  return (
    <div className="page web3-flow">
      <div className="page-header">
        <div>
          <h1 className="page-title">Treasury</h1>
        </div>
        {connected ? (
          <Button size="sm" variant="secondary" onClick={doRefresh} disabled={refreshing}>
            {refreshing ? "Refreshing…" : "Refresh balances"}
          </Button>
        ) : null}
      </div>

      {error ? <div className="error-banner" style={{ marginBottom: 16 }} role="alert">{error}</div> : null}
      {notice ? <div className="flow-notice" role="status">{notice}</div> : null}

      {connected === false ? (
        <Card style={{ marginBottom: 16 }}>
          <div className="field-label" style={{ marginBottom: 8 }}>
            <Icon name="key" size={13} /> Connect Flow
          </div>
          <p className="field-label" style={{ marginBottom: 10 }}>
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
          <section className="flow-hero" aria-label="Wallet">
            <div className="flow-hero-label">Digital dollars in {walletName}</div>
            <div className="flow-hero-total">
              {dollars.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              <span> USD</span>
            </div>
            <div className="flow-hero-sub">USDC, USDT and PYUSD across {balancesByNetwork.length || "your"} networks</div>
            <div className="flow-actions">
              <button type="button" onClick={() => setOpen("receive")}>
                <Icon name="arrow-up-right" size={18} />
                Receive
              </button>
              <button type="button" onClick={() => setOpen("send")} disabled={!networkList.length}>
                <Icon name="send" size={18} />
                Send
              </button>
              <button type="button" onClick={() => setOpen("many")} disabled={!networkList.length}>
                <Icon name="users" size={18} />
                Pay many
              </button>
              <button type="button" disabled aria-describedby="cashout-soon">
                <Icon name="credit-card" size={18} />
                Cash out <span className="flow-soon">Soon</span>
              </button>
            </div>
          </section>

          <div className="flow-grid">
            <Card>
              <div className="field-label" style={{ marginBottom: 10 }}>
                <Icon name="wallet" size={13} /> Balances
              </div>
              {balancesByNetwork.length === 0 ? (
                <div className="empty-state">No balances yet: press Refresh balances.</div>
              ) : (
                balancesByNetwork.map(([net, rows]) => (
                  <div key={net} className="flow-network-row">
                    <NetworkIcon network={net} size={22} />
                    <span className="flow-network-name">{networkName(net)}</span>
                    <span className="flow-network-amounts">
                      {rows.map((w) => (
                        <span key={w.id}>
                          {w.balance} {w.currency}
                        </span>
                      ))}
                    </span>
                  </div>
                ))
              )}
            </Card>

            <Card>
              <div className="flow-row-head">
                <span className="field-label">
                  <Icon name="history" size={13} /> Recent activity
                </span>
                {picked.size ? (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button size="sm" variant="secondary" onClick={checkPicked} disabled={checking}>
                      {checking ? "Checking…" : `Check ${picked.size}`}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={exportPicked}>
                      Export
                    </Button>
                  </span>
                ) : recent.length ? (
                  <Button size="sm" variant="ghost" onClick={exportPicked}>
                    Export CSV
                  </Button>
                ) : null}
              </div>
              {recent.length === 0 ? (
                <div className="empty-state">No payouts yet.</div>
              ) : (
                <>
                  <label className="flow-network-row" style={{ borderTop: 0 }}>
                    <Checkbox
                      checked={allPicked}
                      onChange={(e) => setPicked(e.target.checked ? new Set(recent.map((t) => t.id)) : new Set())}
                      aria-label="Select all"
                    />
                    <span className="field-label">Select all</span>
                  </label>
                  {recent.map((t) => (
                    <label key={t.id} className="flow-network-row">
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
                        aria-label={`Select ${t.amount} ${t.currency}`}
                      />
                      {t.network ? <NetworkIcon network={t.network} size={18} /> : null}
                      <span className="flow-network-name">
                        {t.amount} {t.currency}
                        {t.reason ? <span className="flow-muted"> · {t.reason}</span> : null}
                      </span>
                      <span style={{ marginLeft: "auto" }}>
                        <Badge tone={statusTone(t.status)}>{t.status}</Badge>
                      </span>
                    </label>
                  ))}
                </>
              )}
            </Card>
          </div>

          <div className="flow-grid">
            <Card>
              <div className="field-label" style={{ marginBottom: 8 }}>
                <Icon name="shield-check" size={13} /> Automatic payouts
              </div>
              <p className="field-label" style={{ marginBottom: 10 }}>
                Payouts from Friday (suppliers, wages, expense claims) go out without opening Flow, inside the limits your
                owner sets once in Flow Business: a maximum per payout and per day. Anything bigger is refused, not queued.
              </p>
              <a className="btn btn-secondary btn-sm" href={FLOW_BUSINESS_PAYOUTS_URL} target="_blank" rel="noreferrer">
                Set limits in Flow Business
              </a>
            </Card>

            <Card id="cashout-soon">
              <div className="field-label" style={{ marginBottom: 8 }}>
                <Icon name="credit-card" size={13} /> Cash out to M-Pesa or a bank <span className="flow-soon">Coming soon</span>
              </div>
              <p className="field-label" style={{ margin: 0 }}>
                Turn digital dollars into shillings on M-Pesa or in your bank account, and pay staff and suppliers in
                shillings straight from Friday. Until then, send to an exchange or wallet that pays out locally.
              </p>
            </Card>
          </div>

          <Card style={{ marginBottom: 16 }}>
            <div className="field-label" style={{ marginBottom: 8 }}>
              <Icon name="ledger" size={13} /> How money moves
            </div>
            <div className="flow-explain">
              <div>
                <strong>Card and M-Pesa</strong>
                <p>Paystack and Pesapal take card, M-Pesa and bank payments in shillings, into your own accounts.</p>
              </div>
              <div>
                <strong>Digital dollars</strong>
                <p>
                  Flow takes USDC from anyone, anywhere: at the till (USDC (Flow)), on a request link, or to your address.
                  It lands in this wallet, not a bank.
                </p>
              </div>
              <div>
                <strong>Tax and your books</strong>
                <p>
                  Sales stay in shillings, so VAT and KRA eTIMS work as for any sale (the payment shows as &quot;other&quot;).
                  Coins received are booked to &quot;USDC wallet (Flow)&quot; at the day&apos;s rate.
                </p>
              </div>
            </div>
          </Card>

          {open === "receive" ? <ReceiveModal networks={networkList} isFlow={isFlow} onClose={() => setOpen(null)} /> : null}
          {open === "send" ? (
            <SendModal networks={networkList} wallets={wallets} onSent={(t) => setTransactions((cur) => [t, ...cur])} onClose={() => setOpen(null)} />
          ) : null}
          {open === "many" ? (
            <PayManyModal
              networks={networkList}
              onDone={(r) =>
                setTransactions((cur) => [...r.results.flatMap((x) => (x.transaction ? [x.transaction] : [])), ...cur])
              }
              onClose={() => setOpen(null)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
