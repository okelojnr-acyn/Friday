import { useEffect, useState } from "react";
import { ApiError } from "../../lib/api";
import { getIntegration, setIntegration } from "../../lib/integrations";
import { apiReady } from "../../shell/integrations";
import {
  fetchTransactions,
  fetchWalletProvider,
  fetchWallets,
  refreshTransactionStatus,
  refreshWallets,
  requestPayout,
  type Transaction,
  type Wallet,
} from "../../lib/web3";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { FieldWrap, Input } from "../../ui/Field";
import { Badge, statusTone } from "../../ui/Badge";
import { Icon } from "../../ui/Icon";

/** The one hand-written screen in apps/web3 (same justification as the
 * POS register and Invoicing's "New Invoice" -- see ARCHITECTURE.md):
 * connecting a provider and requesting a payout aren't CRUD forms, so
 * they don't go through the generic ResourceSpec renderer. The raw
 * Wallet/Transaction lists are still reachable at /web3/wallet and
 * /web3/transaction through the normal schema-driven screens. */
export function TreasuryPage() {
  // Which wallet the Treasury uses: Flow, or the legacy Acyn Wallet.
  const [provider, setProvider] = useState<"flow" | "acyn_wallet" | null | undefined>(undefined);
  const connected = provider === undefined ? null : provider !== null;
  const [apiKey, setApiKey] = useState("");
  const [connecting, setConnecting] = useState(false);

  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [toAddress, setToAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("USDC");
  const [network, setNetwork] = useState("");
  const [reason, setReason] = useState("");
  const [submittingPayout, setSubmittingPayout] = useState(false);
  const [copied, setCopied] = useState(false);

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

  async function doRefreshWallets() {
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

  async function submitPayout() {
    if (!toAddress.trim() || !amount.trim() || !network.trim()) {
      setError("To address, amount, and network are required");
      return;
    }
    setSubmittingPayout(true);
    setError(null);
    try {
      const txn = await requestPayout({ to_address: toAddress.trim(), currency, amount: amount.trim(), network: network.trim(), reason });
      setTransactions((cur) => [txn, ...cur]);
      setToAddress("");
      setAmount("");
      setReason("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not request payout");
    } finally {
      setSubmittingPayout(false);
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

  async function copyAddress(address: string) {
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const receiveAddress = wallets[0]?.address || "";
  const walletName = provider === "acyn_wallet" ? "Acyn Wallet" : "Flow";

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Treasury</h1>
        </div>
      </div>

      {error ? <div className="error-banner" style={{ marginBottom: 16 }}>{error}</div> : null}

      {connected === false ? (
        <Card style={{ marginBottom: 16 }}>
          <div className="field-label" style={{ marginBottom: 8 }}>
            <Icon name="key" size={13} /> Connect Flow
          </div>
          <p className="field-label" style={{ marginBottom: 10 }}>
            Flow holds your business's USDC; Friday shows the balances and asks Flow for payouts, which wait for
            approval in Flow. Paste the partner API key from your Flow business account.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <Input
              aria-label="Flow partner API key"
              name="flow_api_key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="pk_live_…"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              style={{ flex: 1 }}
            />
            <Button onClick={connect} disabled={connecting}>
              {connecting ? "Connecting…" : "Connect"}
            </Button>
          </div>
        </Card>
      ) : null}

      {connected ? (
        <>
          {receiveAddress ? (
            <Card style={{ marginBottom: 16 }}>
              <div className="field-label" style={{ marginBottom: 8 }}>
                <Icon name="arrow-up-right" size={13} /> Receive
              </div>
              <p className="field-label" style={{ marginBottom: 8 }}>
                Share this address to get paid: {walletName} credits deposits by itself, nothing to do here.
              </p>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Input value={receiveAddress} readOnly style={{ flex: 1, fontFamily: "monospace" }} />
                <Button size="sm" variant="secondary" onClick={() => copyAddress(receiveAddress)}>
                  {copied ? "Copied!" : "Copy"}
                </Button>
              </div>
            </Card>
          ) : null}

          <Card style={{ marginBottom: 16 }}>
            <div className="page-header" style={{ marginBottom: 10 }}>
              <div className="field-label">
                <Icon name="wallet" size={13} /> Balances
              </div>
              <Button size="sm" variant="secondary" onClick={doRefreshWallets} disabled={refreshing}>
                {refreshing ? "Refreshing…" : "Refresh"}
              </Button>
            </div>
            {wallets.length === 0 ? (
              <div className="empty-state">No balances yet: press Refresh to read them from {walletName}.</div>
            ) : (
              wallets.map((w) => (
                <div key={w.id} className="pos-totals-row">
                  <span>
                    {w.network} · {w.currency}
                  </span>
                  <span>{w.balance}</span>
                </div>
              ))
            )}
          </Card>

          <Card style={{ marginBottom: 16 }}>
            <div className="field-label" style={{ marginBottom: 10 }}>
              Request payout
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <FieldWrap label="To address">
                <Input value={toAddress} onChange={(e) => setToAddress(e.target.value)} style={{ width: 220 }} />
              </FieldWrap>
              <FieldWrap label="Amount">
                <Input value={amount} onChange={(e) => setAmount(e.target.value)} style={{ width: 100 }} />
              </FieldWrap>
              <FieldWrap label="Currency">
                <Input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} style={{ width: 80 }} />
              </FieldWrap>
              <FieldWrap label="Network">
                <Input value={network} onChange={(e) => setNetwork(e.target.value)} style={{ width: 140 }} placeholder="base" />
              </FieldWrap>
              <FieldWrap label="Reason">
                <Input value={reason} onChange={(e) => setReason(e.target.value)} style={{ width: 160 }} />
              </FieldWrap>
            </div>
            <Button style={{ marginTop: 10 }} onClick={submitPayout} disabled={submittingPayout}>
              {submittingPayout ? "Requesting…" : "Request payout"}
            </Button>
            <p className="field-label" style={{ marginTop: 8 }}>
              Nothing is sent from here: {walletName} queues the payout until it is approved there.
            </p>
          </Card>

          <Card>
            <div className="field-label" style={{ marginBottom: 10 }}>
              Recent transactions
            </div>
            {transactions.length === 0 ? (
              <div className="empty-state">No payouts or credit transfers yet.</div>
            ) : (
              transactions.slice(0, 10).map((t) => (
                <div key={t.id} className="pos-totals-row">
                  <span>
                    {t.kind === "payout" ? "Payout" : "Credit transfer"} · {t.amount} {t.currency}
                  </span>
                  <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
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
