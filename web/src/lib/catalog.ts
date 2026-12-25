import { api, LONG } from "./api";
import type { AppCatalogEntry } from "./types";

export const fetchCatalog = () => api.cached<AppCatalogEntry[]>("/orgs/apps", LONG);
export const installApp = (name: string) => api.post<void>(`/orgs/apps/${name}/install`);
export const uninstallApp = (name: string) => api.del<void>(`/orgs/apps/${name}/install`);

export interface TradeInfo {
  /** "" when not known yet. */
  trade: string;
  trades: { key: string; label: string }[];
  /** Friday Host sets the type; Friday shows it read-only (an older kernel: absent). */
  managed?: boolean;
}
/** What the business does (an older kernel: null, and nothing is suggested). */
export const fetchTrade = () => api.cached<TradeInfo>("/orgs/trade", LONG).catch(() => null);
/** Saves the trade and turns on the apps it uses that are off (never off);
 * says which. An older kernel ignores turn_on and answers nothing. */
export const saveTrade = (trade: string) =>
  api.put<{ trade: string; turned_on: string[] } | undefined>("/orgs/trade", { trade, turn_on: true });
