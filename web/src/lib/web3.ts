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
  kind: "payout" | "credit_transfer";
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
}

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
