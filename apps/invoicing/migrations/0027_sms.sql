-- Texts to customers (SMS through Africa's Talking): a customer's phone,
-- and one row per text sent. `key` names the event (a shop order's state,
-- an invoice sent to a number, a receipt), so each is texted once; the
-- rows of the last day are the business's daily cap. Delivery reports
-- fill in `status` by the provider's message id.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';

CREATE TABLE sms_messages (
    id          UUID PRIMARY KEY,
    org_id      UUID NOT NULL,
    key         TEXT NOT NULL,
    phone       TEXT NOT NULL,
    message     TEXT NOT NULL,
    provider_id TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'sending',
    cost        TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (org_id, key)
);
CREATE INDEX idx_sms_messages_day ON sms_messages (org_id, created_at);
CREATE INDEX idx_sms_messages_provider ON sms_messages (org_id, provider_id) WHERE provider_id <> '';
ALTER TABLE sms_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sms_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY sms_messages_org_isolation ON sms_messages
    USING (org_id = current_setting('app.current_org_id', true)::uuid)
    WITH CHECK (org_id = current_setting('app.current_org_id', true)::uuid);
