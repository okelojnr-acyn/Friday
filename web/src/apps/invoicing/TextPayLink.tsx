import { useEffect, useState } from "react";
import { ApiError } from "../../lib/api";
import { smsConnected, textInvoice } from "../../lib/sms";
import { Button } from "../../ui/Button";
import { FieldWrap, Input } from "../../ui/Field";

/** Texts a sent invoice's pay link to the customer's phone (SMS through
 * Africa's Talking or Talk Sasa). Nothing shows until the business connects SMS. */
export function TextPayLink({ invoiceId, phone: onFile }: { invoiceId: string; phone: string }) {
  const [on, setOn] = useState(false);
  const [phone, setPhone] = useState(onFile);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    smsConnected().then(setOn);
  }, []);
  if (!on) return null;

  async function send() {
    setBusy(true);
    setError(null);
    try {
      setSent((await textInvoice(invoiceId, phone.trim())).sent_to);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not text it");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      style={{ display: "grid", gap: 8 }}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <FieldWrap
        label="Customer's phone"
        hint="One text with the amount and the pay link. Each number gets it once. Left empty, the phone saved on the customer is used."
      >
        <Input
          type="tel"
          inputMode="tel"
          autoComplete="off"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="0712 345 678"
        />
      </FieldWrap>
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? "Texting…" : "Text the pay link"}
        </Button>
      </div>
      {sent ? <p className="field-label" role="status">Texted to {sent}.</p> : null}
      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}
    </form>
  );
}
