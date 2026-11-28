import { api } from "./api";
import { listIntegrations } from "./integrations";

/** Texts to customers (apps/invoicing/app/sms.py), offered only when the
 * business connected SMS (Africa's Talking). */
export const SMS_PROVIDER = "africastalking";
export const smsConnected = () =>
  listIntegrations()
    .then((rows) => rows.some((r) => r.provider === SMS_PROVIDER))
    .catch(() => false);

/** A sent invoice's pay link; an empty phone uses the customer's. */
export const textInvoice = (invoiceId: string, phone = "") =>
  api.post<{ sent_to: string }>(`/api/invoicing/invoices/${invoiceId}/sms`, { phone });

/** A till receipt, by the number printed on it. */
export const textReceipt = (number: string, phone: string) =>
  api.post<{ sent_to: string }>(`/api/invoicing/pos/sales/${encodeURIComponent(number)}/sms`, { phone });
