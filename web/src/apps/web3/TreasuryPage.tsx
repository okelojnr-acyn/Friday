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
  requestPayout,
  type Transaction,
  type Wallet,
  type WalletNetwork,
} from "../../lib/web3";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { FieldWrap, Input, Select } from "../../ui/Field";
import { Badge, statusTone } from "../../ui/Badge";
import { Icon } from "../../ui/Icon";
import { NetworkIcon, byNetworkPriority, networkName } from "./NetworkIcon";

// Flow sends these from the business wallet (its Business API payouts).
const PAYOUT_CURRENCIES = ["USDC", "USDT", "EURC", "PYUSD"];
// Where the owner turns automatic payouts on and sets the limits.
const FLOW_BUSINESS_PAYOUTS_URL = "https://business.truebell.io/api-keys/manage";

/** Treasury, in Flow's colours: the business's own Flow wallet, through
 * Flow's Business API (the key the business claims in Flow Business). One
 * hand-written screen (see ARCHITECTURE.md) because receive, send and
 * connect aren't CRUD forms; the raw lists stay at /web3/wallet and
 * /web3/transaction. */
export function TreasuryPage() {
  // Which wallet the Treasury uses: Flow, or the legacy Acyn Wallet.
  const [provider, setProvider] = useState<"flow" | "acyn_wallet" | null | undefined>(undefined);
  const connected = provider === undefined ? null : provider !== null;
  const [apiKey, setApiKey] = useState("");
  const [connecting, setConnecting] = useState(false);

  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [networks, setNetworks] = useState<WalletNetwork[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [receiveNetwork, setReceiveNetwork] = useState("");
  const [copied, setCopied] = useState(false);

  const [toAddress, setToAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [sendNetwork, setSendNetwork] = useState("");
  const [currency, setCurrency] = useState("USDC");
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);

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
    // An older Web3 app has no /wallets/networks: fall back to the networks
    // already cached with a balance.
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
  const stableTotal = wallets
    .filter((w) => ["USDC", "USDT", "PYUSD"].includes(w.currency.toUpperCase()))
    .reduce((sum, w) => sum + (Number(w.balance) || 0), 0);

  const rNet = receiveNetwork || networkList[0] || "";
  const receiveAddress = wallets.find((w) => w.network === rNet && w.address)?.address || "";

  const sNet = sendNetwork || networkList[0] || "";
  const listed = networks.find((n) => n.network === sNet)?.currencies;
  const sendCurrencies = listed ? PAYOUT_CURRENCIES.filter((c) => listed.includes(c)) : PAYOUT_CURRENCIES;
  const sendCurrency = sendCurrencies.includes(currency) ? currency : sendCurrencies[0] ?? "USDC";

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

  async function send() {
    if (!toAddress.trim() || !amount.trim() || !sNet) {
      setError("Enter who to pay, the amount and the network");
      return;
    }
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const txn = await requestPayout({ to_address: toAddress.trim(), currency: sendCurrency, amount: amount.trim(), network: sNet, reason });
      setTransactions((cur) => [txn, ...cur]);
      setToAddress("");
      setAmount("");
      setReason("");
      setNotice(`Sent to Flow: ${txn.amount} ${txn.currency} on ${networkName(sNet)}. It shows as confirmed once it is on chain.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not send the payout");
    } finally {
      setSending(false);
    }
  }

  async function pollStatus(id: string) {
    try {
      const updated = await refreshTransactionStatus(id);
      setTransactions((cur) => cur.map((t) => (t.id === id ? updated : t)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not refresh status");
    }
  }

  async function copyAddress() {
    await navigator.clipboard.writeText(receiveAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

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
            Flow holds your business's stablecoins. In Flow Business, open API keys, claim your key and paste it
            here. Friday then shows your balances, gives you an address to get paid on every network, and sends
            payouts from your wallet.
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
          <div className="flow-hero">
            <div className="flow-hero-label">Dollar stablecoins in {walletName}</div>
            <div className="flow-hero-total">
              {stableTotal.toLocaleString(undefined, { maximumFractionDigits: 2 })}
              <span> USDC, USDT, PYUSD</span>
            </div>
            <div className="flow-hero-sub">
              {wallets.length === 0 ? "Press Refresh balances to read your wallet." : `${balancesByNetwork.length} networks`}
            </div>
          </div>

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
              <div className="field-label" style={{ marginBottom: 10 }}>
                <Icon name="arrow-up-right" size={13} /> Receive
              </div>
              {networkList.length === 0 ? (
                <div className="empty-state">Press Refresh balances to load your addresses.</div>
              ) : (
                <>
                  <div className="flow-chips" role="radiogroup" aria-label="Network to receive on">
                    {networkList.map((n) => (
                      <button
                        key={n}
                        type="button"
                        role="radio"
                        aria-checked={n === rNet}
                        className={n === rNet ? "flow-chip is-on" : "flow-chip"}
                        onClick={() => setReceiveNetwork(n)}
                      >
                        <NetworkIcon network={n} size={16} /> {networkName(n)}
                      </button>
                    ))}
                  </div>
                  {receiveAddress ? (
                    <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
                      <Input
                        aria-label={`Your ${networkName(rNet)} address`}
                        value={receiveAddress}
                        readOnly
                        style={{ flex: 1, fontFamily: "monospace", minWidth: 0 }}
                      />
                      <Button size="sm" variant="secondary" onClick={copyAddress}>
                        {copied ? "Copied" : "Copy"}
                      </Button>
                    </div>
                  ) : (
                    <p className="field-label" style={{ marginTop: 10 }}>
                      No address cached for {networkName(rNet)} yet: press Refresh balances.
                    </p>
                  )}
                  <p className="field-label" style={{ marginTop: 8 }}>
                    Only send {networkName(rNet)} coins to this address. {walletName} credits deposits by itself.
                  </p>
                </>
              )}
            </Card>
          </div>

          <Card style={{ marginBottom: 16 }}>
            <div className="field-label" style={{ marginBottom: 10 }}>
              <Icon name="send" size={13} /> Send a payout
            </div>
            <div className="flow-send">
              <FieldWrap label="Network">
                <Select value={sNet} onChange={(e) => setSendNetwork(e.target.value)}>
                  {networkList.map((n) => (
                    <option key={n} value={n}>
                      {networkName(n)}
                    </option>
                  ))}
                </Select>
              </FieldWrap>
              <FieldWrap label="Currency">
                <Select value={sendCurrency} onChange={(e) => setCurrency(e.target.value)}>
                  {sendCurrencies.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </FieldWrap>
              <FieldWrap label="Amount">
                <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
              </FieldWrap>
              <FieldWrap label="Pay to (address)">
                <Input
                  value={toAddress}
                  onChange={(e) => setToAddress(e.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                  style={{ fontFamily: "monospace" }}
                />
              </FieldWrap>
              <FieldWrap label="What for">
                <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Supplier invoice 1042" />
              </FieldWrap>
            </div>
            <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 12 }}>
              <Button variant="primary" onClick={send} disabled={sending || !connected}>
                {sending ? "Sending…" : `Send ${sendCurrency}`}
              </Button>
              <span className="field-label">
                With automatic payouts on, Flow sends it straight away. If it's over your limits, or payouts are off,
                Flow says so here.
              </span>
            </div>
          </Card>

          <Card style={{ marginBottom: 16 }} className="flow-auto">
            <div className="field-label" style={{ marginBottom: 6 }}>
              <Icon name="shield-check" size={13} /> Automatic payouts
            </div>
            <p className="field-label" style={{ marginBottom: 10 }}>
              Payouts from Friday (suppliers, payroll, expense claims) go out without opening Flow, inside the limits
              your owner sets once in Flow Business: a maximum per payout and per day. Anything bigger is refused, not
              queued.
            </p>
            <a className="btn btn-secondary btn-sm" href={FLOW_BUSINESS_PAYOUTS_URL} target="_blank" rel="noreferrer">
              Set limits in Flow Business
            </a>
          </Card>

          <Card>
            <div className="field-label" style={{ marginBottom: 10 }}>
              <Icon name="history" size={13} /> Recent payouts
            </div>
            {transactions.length === 0 ? (
              <div className="empty-state">No payouts yet.</div>
            ) : (
              transactions.slice(0, 10).map((t) => (
                <div key={t.id} className="flow-network-row">
                  {t.network ? <NetworkIcon network={t.network} size={18} /> : null}
                  <span className="flow-network-name">
                    {t.kind === "payout" ? "Payout" : "Credit transfer"} · {t.amount} {t.currency}
                    {t.reason ? <span className="flow-muted"> · {t.reason}</span> : null}
                  </span>
                  <span style={{ display: "flex", gap: 8, alignItems: "center", marginLeft: "auto" }}>
                    <Badge tone={statusTone(t.status)}>{t.status}</Badge>
                    <Button size="sm" variant="ghost" aria-label="Check status" onClick={() => pollStatus(t.id)}>
                      <Icon name="history" size={13} />
                    </Button>
                  </span>
                </div>
              ))
            )}
          </Card>
        </>
      ) : null}
    </div>
  );
}
