import { api } from "./api";

export interface Wallet {
  id: string;
  org_id: string;
  provider: string;
  network: string;
  address: string;
  currency: string;
  balance: string;
  updated_at: string;
}

export interface Transaction {
  id: string;
  org_id: string;
  kind: "payout" | "credit_transfer" | "deposit";
  external_id: string;
  status: string;
  amount: string;
  currency: string;
  network: string;
  to_address: string;
  reason: string;
  created_at: string;
  updated_at: string;
}

export interface PayoutRequest {
  to_address: string;
  currency: string;
  amount: string;
  network: string;
  reason: string;
  /** What it was for; the books use the matching account. An older Web3 app ignores it. */
  category?: PayoutCategory;
}

/** What a payout was for -> its account in the books. */
export type PayoutCategory = "supplier" | "wages" | "staff" | "owner" | "expense";
export const PAYOUT_CATEGORIES: { value: PayoutCategory; label: string }[] = [
  { value: "supplier", label: "Paying a supplier" },
  { value: "wages", label: "Wages" },
  { value: "staff", label: "Paying staff back" },
  { value: "owner", label: "Owner taking money out" },
  { value: "expense", label: "Shop expense" },
];

/** Which wallet the Treasury uses. An older Web3 app answers 404. */
export const fetchWalletProvider = () => api.get<{ provider: "flow" | "acyn_wallet" | null }>("/api/web3/wallets/provider");
/** The wallet's networks and currencies (Flow's labels: "mainnet" is
 * Ethereum). An older Web3 app answers 404: the page falls back to the
 * networks it already has balances for. */
export interface WalletNetwork {
  network: string;
  display_name: string;
  currencies: string[];
}
export const fetchWalletNetworks = () => api.get<WalletNetwork[]>("/api/web3/wallets/networks");
export const fetchWallets = () => api.get<Wallet[]>("/api/web3/wallets");
export const refreshWallets = () => api.post<Wallet[]>("/api/web3/wallets/refresh");
export const fetchTransactions = () => api.get<Transaction[]>("/api/web3/transactions");
export const requestPayout = (body: PayoutRequest) => api.post<Transaction>("/api/web3/transactions/payout", body);
export const refreshTransactionStatus = (id: string) =>
  api.post<Transaction>(`/api/web3/transactions/${id}/refresh-status`);

export interface CoinPrice {
  usd: number;
  usd_24h_change?: number | null;
  /** Unix seconds; an older Web3 app doesn't send it. */
  last_updated_at?: number;
  /** CoinGecko's logo, name and symbol; an older Web3 app doesn't send them. */
  image?: string;
  name?: string;
  symbol?: string;
}

/** Web3's other mini-app: live prices via CoinGecko, no wallet or API key
 * needed. `ids` omitted falls back to the org's saved watchlist (or a
 * small sensible default) -- see apps/web3/app/main.py's market_prices. */
export const fetchMarketPrices = (ids?: string[]) =>
  api.get<Record<string, CoinPrice>>(`/api/web3/market/prices${ids ? `?ids=${ids.join(",")}` : ""}`);

export interface TrendingCoin {
  item: { id: string; name: string; symbol?: string; thumb?: string; small?: string; data?: { price?: number; price_change_percentage_24h?: { usd?: number } } };
}
export const fetchTrending = () => api.get<TrendingCoin[]>("/api/web3/market/trending");

/** Receive: the wallet's address on a network, with a QR of it. */
export const fetchReceive = (network: string) =>
  api.get<{ network: string; address: string; qr_svg: string }>(`/api/web3/wallets/receive?network=${encodeURIComponent(network)}`);

/** Ask for an exact amount (Flow): its tagged amount, a wallet link and a QR. */
export interface PaymentRequest {
  id: string;
  status: "pending" | "paid" | "expired" | "cancelled";
  address: string;
  amount: string;
  baseAmount?: string;
  currency: string;
  network: string;
  expiresAt: string;
  paymentUri?: string | null;
  qr_svg?: string;
}
export const createPaymentRequest = (body: { network: string; currency: string; amount: string; description?: string }) =>
  api.post<PaymentRequest>("/api/web3/wallets/requests", body);
export const fetchPaymentRequest = (id: string) => api.get<PaymentRequest>(`/api/web3/wallets/requests/${id}`);

/** Pay many: each row its own payout; one refused row never stops the rest. */
export interface BulkResult {
  results: { row: number; ok: boolean; transaction?: Transaction; error?: string }[];
  sent: number;
  failed: number;
}
export const bulkPayouts = (body: {
  network: string;
  currency: string;
  category?: PayoutCategory;
  rows: { to_address: string; amount: string; reason: string }[];
}) =>
  api.post<BulkResult>("/api/web3/transactions/payouts/bulk", body);

/** USD and KES per coin (Flow); empty without Flow or on an older Web3 app. */
export const fetchRates = () =>
  api.get<{ rates: Record<string, { usd: number | null; kes: number | null }>; usdKes: number | null }>("/api/web3/wallets/rates");

/** USD and KES per coin, from fetchRates. */
export type Rates = Record<string, { usd: number | null; kes: number | null }>;

/** Flow's words for a payout's state, in plain terms. */
export function payoutState(status: string): { label: string; tone: "ok" | "wait" | "bad" } {
  const s = status.toLowerCase();
  if (["confirmed", "approved", "acsc", "paid"].includes(s)) return { label: "Sent", tone: "ok" };
  if (["rejected", "failed", "rjct", "cancelled"].includes(s)) return { label: "Failed", tone: "bad" };
  return { label: "Pending", tone: "wait" };
}


/** Money that arrived on its own (not a till sale or an invoice), waiting to be booked. */
export interface IncomingDeposit {
  tx_id: string;
  network: string;
  amount: string;
  currency: string;
  created_at: string | null;
}
export type DepositCategory = "sale" | "debt" | "owner" | "donation";
export const DEPOSIT_CATEGORIES: { value: DepositCategory; label: string }[] = [
  { value: "sale", label: "A sale" },
  { value: "debt", label: "A customer paid what they owed" },
  { value: "owner", label: "Owner put money in" },
  { value: "donation", label: "A donation" },
];
export const fetchIncoming = () => api.get<IncomingDeposit[]>("/api/web3/wallets/incoming");
export const bookDeposit = (body: { tx_id: string; network: string; category: DepositCategory }) =>
  api.post<Transaction>("/api/web3/wallets/incoming/book", body);
