import { useEffect, useState } from "react";
import { Card } from "../ui/Card";
import { KERNEL_URL } from "../lib/runtimeConfig";

type State = "checking" | "paid" | "failed" | "pending" | "unknown";

const TEXT: Record<State, { title: string; body: string }> = {
  checking: { title: "Checking your payment", body: "One moment while we ask the payment provider." },
  paid: { title: "Payment received", body: "Thank you. The business has your payment. You can close this page." },
  failed: {
    title: "Payment didn't go through",
    body: "No money was taken. Go back to the shop or the payment link to try again, or choose another way to pay.",
  },
  pending: {
    title: "Waiting for confirmation",
    body: "We haven't had confirmation from the payment provider yet. If you approved the payment, the business will see it shortly; if not, nothing was taken.",
  },
  unknown: {
    title: "Thank you",
    body: "If you completed the payment, the business sees it as soon as the payment provider confirms it.",
  },
};

/** Where a customer lands after a Friday checkout or pay link (Paystack,
 * Pesapal), paid or not. Public. It never claims a payment on its own: it
 * asks invoicing, which asks the provider (GET /external/webhooks/return-status). */
export function PaidPage() {
  const params = new URLSearchParams(window.location.search);
  const org = params.get("o") ?? "";
  const invoice = params.get("i") ?? "";
  const [state, setState] = useState<State>(org && invoice ? "checking" : "unknown");

  useEffect(() => {
    if (!org || !invoice) return;
    let stop = false;
    let tries = 0;
    const url = `${KERNEL_URL}/external/webhooks/return-status?o=${encodeURIComponent(org)}&i=${encodeURIComponent(invoice)}`;
    const ask = async () => {
      tries++;
      let next: State = "pending";
      try {
        const res = await fetch(url);
        const body = res.ok ? ((await res.json()) as { status?: string }) : {};
        next = body.status === "paid" || body.status === "failed" ? body.status : "pending";
      } catch {
        next = "pending";
      }
      if (stop) return;
      // M-Pesa and cards can take a little while: keep asking for about a minute.
      if (next === "pending" && tries < 12) {
        setTimeout(() => void ask(), 5000);
        if (tries > 1) setState("pending");
        return;
      }
      setState(next);
    };
    void ask();
    return () => {
      stop = true;
    };
  }, [org, invoice]);

  const t = TEXT[state];
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-sm p-6">
        <h1 className="page-title" style={{ marginBottom: 8 }} aria-live="polite">
          {t.title}
        </h1>
        <p style={{ margin: 0 }}>{t.body}</p>
      </Card>
    </div>
  );
}
