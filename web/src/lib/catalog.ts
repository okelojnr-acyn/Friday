import { api, LONG } from "./api";
import type { AppCatalogEntry } from "./types";

export const fetchCatalog = () => api.cached<AppCatalogEntry[]>("/orgs/apps", LONG);
export const installApp = (name: string) => api.post<void>(`/orgs/apps/${name}/install`);
export const uninstallApp = (name: string) => api.del<void>(`/orgs/apps/${name}/install`);

export interface TradeInfo {
  /** "" when not known yet. */
  trade: string;
  trades: { key: string; label: string }[];
}
/** What the business does (an older kernel: null, and nothing is suggested). */
export const fetchTrade = () => api.cached<TradeInfo>("/orgs/trade", LONG).catch(() => null);
export const saveTrade = (trade: string) => api.put<void>("/orgs/trade", { trade });
