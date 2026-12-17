import { api } from "./api";
import { listIntegrations } from "./integrations";

/** Texts to customers (apps/invoicing/app/sms.py), offered only when the
 * business connected SMS (Africa's Talking or Talk Sasa), or turned on
 * Friday Host's (paid from its Friday Host credits). */
export const SMS_PROVIDERS = ["africastalking", "talksasa", "fridayhost_sms"];
export const hasSms = (providers: string[]) => providers.some((p) => SMS_PROVIDERS.includes(p));
export const smsConnected = () =>
  listIntegrations()
    .then((rows) => hasSms(rows.map((r) => r.provider)))
    .catch(() => false);

/** A sent invoice's pay link; an empty phone uses the customer's. */
export const textInvoice = (invoiceId: string, phone = "") =>
  api.post<{ sent_to: string }>(`/api/invoicing/invoices/${invoiceId}/sms`, { phone });

/** A till receipt, by the number printed on it. */
export const textReceipt = (number: string, phone: string) =>
  api.post<{ sent_to: string }>(`/api/invoicing/pos/sales/${encodeURIComponent(number)}/sms`, { phone });
