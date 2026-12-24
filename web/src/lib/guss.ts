import { api } from "./api";

/** The org's Guss, reached through the kernel (kernel/internal/guss). */
/** linked: this person's Telegram is linked (missing on an older kernel).
 * shared: the business uses Friday Host's shared Guss; shared_available:
 * this Friday has one to turn on (Friday Cloud). */
export const gussStatus = () =>
  api.get<{ connected: boolean; linked?: boolean; shared?: boolean; shared_available?: boolean }>("/guss/status");
/** The owner turns on the shared Guss (Friday Cloud): no bot to make. */
export const turnOnSharedGuss = () => api.post<{ shared: boolean; bot: string }>("/guss/shared");
export const gussChat = (text: string) => api.post<{ reply: string }>("/guss/chat", { text });
export const gussReport = (window: "day" | "week" | "month") =>
  api.get<{ reply: string }>(`/guss/report?window=${window}`);

export type GussAccessLevel = "none" | "read" | "write";

export interface GussLink {
  telegram_id: number;
  telegram_name: string;
  user_id: string;
  email: string;
  role: string;
  guss_role: string;
}

export interface GussAccess {
  access: Record<string, GussAccessLevel>;
  apps: string[];
  has_service_key: boolean;
  links: GussLink[];
  /** Guss's Telegram bot, once Guss has reported it ("" before). */
  bot_username?: string;
}

/** What Guss may do per app, its key, and linked people
 * (kernel/internal/guss/link.go). */
export const getGussAccess = () => api.get<GussAccess>("/guss/access");
export const setGussAccess = (access: Record<string, GussAccessLevel>) =>
  api.put<{ access: Record<string, GussAccessLevel> }>("/guss/access", { access });
export const newGussServiceKey = () => api.post<{ key: string }>("/guss/service-key");
/** sessionOnly: the link ends when this sign-in does (log out, signed out, expired). */
export const linkGussTelegram = (code: string, sessionOnly = false) =>
  api.post<{ telegram_id: number; telegram_name: string }>("/guss/link", { code, session_only: sessionOnly });
/** One tap: a Telegram link that opens Guss and links this account. */
export const gussWebLink = (sessionOnly = false) =>
  api.post<{ link: string; bot: string }>("/guss/link-code", { session_only: sessionOnly });
export const unlinkGussTelegram = (telegramId: number) => api.del<void>(`/guss/links/${telegramId}`);

export interface GussVoidRequest {
  number: number;
  entry_number: number;
  entry: string;
  requested_by: string;
  reason: string;
  requested_at: string;
}

/** Void requests waiting for an owner or admin (kernel/internal/guss). */
export const listGussVoids = () => api.get<{ requests: GussVoidRequest[] }>("/guss/voids");
export const decideGussVoid = (number: number, approve: boolean) =>
  api.post<{ reply: string }>(`/guss/voids/${number}`, { approve });
