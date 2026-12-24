"""Texts to customers (SMS, Africa's Talking or Talk Sasa): the adapters' requests, phone
numbers, once per event, the daily cap, shop orders, invoices, receipts
and delivery reports."""

import json
from urllib.parse import parse_qs

import httpx
import pytest
from friday_common.integrations import AfricasTalkingProvider, FridayHostSmsProvider, TalkSasaProvider
from friday_common.integrations.africastalking import fit_sms
from friday_common.phone import e164

from app import main as main_mod
from app import sms

OK = {"SMSMessageData": {"Message": "Sent to 1/1", "Recipients": [
    {"statusCode": 101, "number": "+254712345678", "status": "Success", "cost": "KES 0.8000", "messageId": "ATPid_1"}
]}}


def test_phone_numbers_become_e164():
    for raw, want in [
        ("0712 345 678", "+254712345678"), ("+254 712-345-678", "+254712345678"), ("254712345678", "+254712345678"),
        ("712345678", "+254712345678"), ("00254712345678", "+254712345678"), ("0112345678", "+254112345678"),
        ("+256 772 123456", "+256772123456"),
    ]:
        assert e164(raw) == want, raw
    for bad in ("", "12345", "0812345678", "07123456789", "call me", "+1234"):
        assert e164(bad) == "", bad


def test_long_text_fits_one_sms():
    assert fit_sms("short") == "short"
    cut = fit_sms("x" * 300)
    assert len(cut) == 160 and cut.endswith("...")
    link = "https://paystack.com/pay/abc"
    text = sms.compose("Duka", "y " * 200, link)
    assert text.endswith(" " + link) and len(text) <= 160, "the link stays whole"


async def test_adapter_posts_the_form_africas_talking_expects():
    seen = []

    def handler(req: httpx.Request):
        seen.append(req)
        return httpx.Response(200, json=OK)

    out = await AfricasTalkingProvider(
        {"username": "sandbox", "api_key": "k-123", "sender_id": "DUKA"}, transport=httpx.MockTransport(handler)
    ).send("+254712345678", "hello")
    req = seen[0]
    assert str(req.url) == "https://api.sandbox.africastalking.com/version1/messaging" and req.method == "POST"
    assert req.headers["apiKey"] == "k-123" and req.headers["Accept"] == "application/json"
    assert {k: v[0] for k, v in parse_qs(req.content.decode()).items()} == {
        "username": "sandbox", "to": "+254712345678", "message": "hello", "from": "DUKA"
    }
    assert out == {"message_id": "ATPid_1", "status": "Success", "cost": "KES 0.8000"}

    live = []
    await AfricasTalkingProvider(
        {"username": "duka", "api_key": "k"}, transport=httpx.MockTransport(lambda r: live.append(r) or httpx.Response(201, json=OK))
    ).send("+254712345678", "hi")
    assert live[0].url.host == "api.africastalking.com" and "from" not in parse_qs(live[0].content.decode())


async def test_adapter_retries_a_5xx_once_only_and_rejects_a_refused_number():
    calls = []

    def flaky(req):
        calls.append(req)
        return httpx.Response(503 if len(calls) == 1 else 201, json=OK)

    await AfricasTalkingProvider({"username": "u", "api_key": "k"}, transport=httpx.MockTransport(flaky)).send("+254712345678", "x")
    assert len(calls) == 2

    calls.clear()
    down = httpx.MockTransport(lambda r: calls.append(r) or httpx.Response(500))
    with pytest.raises(httpx.HTTPStatusError):
        await AfricasTalkingProvider({"username": "u", "api_key": "k"}, transport=down).send("+254712345678", "x")
    assert len(calls) == 2, "never a loop"

    refused = {"SMSMessageData": {"Message": "", "Recipients": [{"statusCode": 403, "status": "InvalidPhoneNumber"}]}}
    with pytest.raises(RuntimeError, match="InvalidPhoneNumber"):
        await AfricasTalkingProvider(
            {"username": "u", "api_key": "k"}, transport=httpx.MockTransport(lambda r: httpx.Response(201, json=refused))
        ).send("+254712345678", "x")


async def test_talk_sasa_adapter_posts_json_with_a_bearer_token():
    seen = []
    ok = {"status": "success", "message": "sent", "data": {"uid": "ts-1", "to": "254712345678", "status": "Delivered", "cost": "1"}}

    def handler(req: httpx.Request):
        seen.append(req)
        return httpx.Response(200, json=ok)

    out = await TalkSasaProvider(
        {"api_token": "t-123", "sender_id": " DUKA "}, transport=httpx.MockTransport(handler)
    ).send("+254712345678", "hello")
    req = seen[0]
    assert str(req.url) == "https://bulksms.talksasa.com/api/v3/sms/send" and req.method == "POST"
    assert req.headers["Authorization"] == "Bearer t-123" and req.headers["Accept"] == "application/json"
    assert json.loads(req.content) == {"recipient": "254712345678", "sender_id": "DUKA", "type": "plain", "message": "hello"}
    assert out == {"message_id": "ts-1", "status": "Delivered", "cost": "1"}


async def test_talk_sasa_refusal_comes_as_200_and_raises_and_5xx_retries_once():
    refused = httpx.MockTransport(lambda r: httpx.Response(200, json={"status": "error", "message": "Insufficient balance"}))
    with pytest.raises(RuntimeError, match="Insufficient balance"):
        await TalkSasaProvider({"api_token": "t", "sender_id": "S"}, transport=refused).send("+254712345678", "x")

    calls = []
    down = httpx.MockTransport(lambda r: calls.append(r) or httpx.Response(502))
    with pytest.raises(httpx.HTTPStatusError):
        await TalkSasaProvider({"api_token": "t", "sender_id": "S"}, transport=down).send("+254712345678", "x")
    assert len(calls) == 2, "never a loop"

    listed = httpx.MockTransport(lambda r: httpx.Response(200, json={"status": "success", "data": [{"uid": "u9"}]}))
    out = await TalkSasaProvider({"api_token": "t", "sender_id": "S"}, transport=listed).send("+254712345678", "x")
    assert out == {"message_id": "u9", "status": "", "cost": ""}


async def test_the_connected_provider_sends_and_talk_sasa_wins_when_both_are(monkeypatch):
    stored = {}

    async def integration(org_id, provider):
        return stored.get(provider, {})

    monkeypatch.setattr(sms, "get_integration_config", integration)
    assert await sms.sms_config("o") == {}
    stored["africastalking"] = {"username": "duka", "api_key": "k"}
    at = await sms.sms_config("o")
    assert at["provider"] == "africastalking" and isinstance(sms.provider(at), AfricasTalkingProvider)
    stored["talksasa"] = {"api_token": "t"}
    assert (await sms.sms_config("o"))["provider"] == "africastalking", "no sender ID: Talk Sasa isn't usable yet"
    stored["talksasa"]["sender_id"] = "DUKA"
    ts = await sms.sms_config("o")
    assert ts["provider"] == "talksasa" and isinstance(sms.provider(ts), TalkSasaProvider)
    del stored["africastalking"]
    assert (await sms.sms_config("o"))["provider"] == "talksasa"


async def test_friday_host_sms_is_used_only_without_the_business_own_account(monkeypatch):
    stored = {"fridayhost_sms": {"api_key": "fhk_x", "base_url": "https://api.test"}}

    async def integration(org_id, provider):
        return stored.get(provider, {})

    monkeypatch.setattr(sms, "get_integration_config", integration)
    fh = await sms.sms_config("o")
    assert fh["provider"] == "fridayhost_sms" and isinstance(sms.provider(fh), FridayHostSmsProvider)
    stored["africastalking"] = {"username": "duka", "api_key": "k"}
    assert (await sms.sms_config("o"))["provider"] == "africastalking", "their own account comes first"


async def test_friday_host_sms_posts_with_its_key_and_says_when_credits_ran_out():
    seen = []

    def handler(req: httpx.Request):
        seen.append(req)
        return httpx.Response(200, json={"parts": 2, "charged_micros": 15400, "balance_micros": 1})

    out = await FridayHostSmsProvider(
        {"api_key": "fhk_x", "base_url": "https://api.test/"}, transport=httpx.MockTransport(handler)
    ).send("+254712345678", "hello")
    req = seen[0]
    assert str(req.url) == "https://api.test/messaging/sms" and req.headers["Authorization"] == "Bearer fhk_x"
    assert json.loads(req.content) == {"to": "+254712345678", "message": "hello"}
    assert out["status"] == "sent" and out["cost"] == "2 part(s)"

    broke = httpx.MockTransport(lambda r: httpx.Response(402, json={"error": "not enough credits"}))
    with pytest.raises(RuntimeError, match="credits ran out"):
        await FridayHostSmsProvider({"api_key": "k"}, transport=broke).send("+254712345678", "x")
    calls = []
    down = httpx.MockTransport(lambda r: calls.append(r) or httpx.Response(502, json={"error": "provider down"}))
    with pytest.raises(RuntimeError, match="provider down"):
        await FridayHostSmsProvider({"api_key": "k"}, transport=down).send("+254712345678", "x")
    assert len(calls) == 1, "no retry: a timed-out send may have gone out"


@pytest.fixture
def texts(monkeypatch):
    """SMS connected (cap 200), the business is "Duka" in KES; texts land here."""
    class Sent(list):
        state = {"config": {"username": "duka", "api_key": "k"}, "fail": False}

    sent = Sent()
    state = sent.state

    class Fake:
        def __init__(self, config):
            pass

        async def send(self, to, message):
            if state["fail"]:
                raise RuntimeError("down")
            sent.append((to, message))
            return {"message_id": f"ATPid_{len(sent)}", "status": "Success", "cost": "KES 0.8000"}

    async def config(org_id):
        return state["config"]

    async def business(org_id):
        return "Duka", "KES"

    async def no_integration(org_id, provider):
        return {}

    monkeypatch.setattr(sms, "provider", Fake)
    monkeypatch.setattr(sms, "sms_config", config)
    monkeypatch.setattr(sms, "business", business)
    monkeypatch.setattr(sms, "get_integration_config", no_integration)
    return sent


def shop_event(principal, status, number="1001", phone="0712 345 678"):
    return {"id": f"evt-{number}-{status}", "type": "inventory.shop_order.updated", "org_id": principal.org_id,
            "payload": {"number": number, "status": status, "phone": phone, "email": "", "customer_name": "Amina",
                        "fulfilment": "pickup", "total_cents": 120_000}}


async def test_shop_orders_text_the_shopper_once_per_state(client, principal, kernel_auth_header, texts):
    hook = "/internal/webhooks/shop-order-sms"
    r = await client.post(hook, json=shop_event(principal, "placed"), headers=kernel_auth_header)
    assert r.status_code == 200 and r.json() == {"sms": "sent"}
    assert texts == [("+254712345678", "Duka: order 1001 of KES 1,200.00 received, not paid yet. We'll text you once your payment is confirmed.")]

    again = await client.post(hook, json=shop_event(principal, "placed"), headers=kernel_auth_header)
    assert again.json() == {"sms": "duplicate"} and len(texts) == 1, "a repeat isn't texted again"

    await client.post(hook, json=shop_event(principal, "paid"), headers=kernel_auth_header)
    assert len(texts) == 2 and "is paid" in texts[1][1]
    assert (await client.post(hook, json=shop_event(principal, "completed"), headers=kernel_auth_header)).json() == {"sms": "skipped"}
    assert (await client.post(hook, json=shop_event(principal, "ready", phone=""), headers=kernel_auth_header)).json() == {"sms": "skipped"}
    assert (await client.post(hook, json=shop_event(principal, "ready"))).status_code == 401, "kernel only"

    texts.state["config"] = {}
    r = await client.post(hook, json=shop_event(principal, "ready"), headers=kernel_auth_header)
    assert r.json() == {"sms": "not_connected"} and len(texts) == 2, "nothing extra when SMS isn't connected"


async def test_placed_texts_are_capped_per_phone_per_hour(client, principal, kernel_auth_header, texts):
    hook = "/internal/webhooks/shop-order-sms"
    for n in ("3001", "3002", "3003"):
        assert (await client.post(hook, json=shop_event(principal, "placed", n), headers=kernel_auth_header)).json() == {"sms": "sent"}
    fourth = await client.post(hook, json=shop_event(principal, "placed", "3004", phone="+254712345678"), headers=kernel_auth_header)
    assert fourth.json() == {"sms": "skipped"} and len(texts) == 3, "the same phone, however it's written"
    assert (await client.post(hook, json=shop_event(principal, "placed", "3005", phone="0722 000 111"), headers=kernel_auth_header)).json() == {"sms": "sent"}
    assert (await client.post(hook, json=shop_event(principal, "paid", "3001"), headers=kernel_auth_header)).json() == {"sms": "sent"}


async def test_daily_cap_and_a_failed_send_can_be_tried_again(client, principal, kernel_auth_header, texts):
    hook = "/internal/webhooks/shop-order-sms"
    texts.state["fail"] = True
    assert (await client.post(hook, json=shop_event(principal, "placed", "2001"), headers=kernel_auth_header)).json() == {"sms": "failed"}
    texts.state["fail"] = False
    assert (await client.post(hook, json=shop_event(principal, "placed", "2001"), headers=kernel_auth_header)).json() == {"sms": "sent"}

    texts.state["config"] = {"username": "duka", "api_key": "k", "daily_cap": "1"}
    r = await client.post(hook, json=shop_event(principal, "paid", "2001"), headers=kernel_auth_header)
    assert r.json() == {"sms": "capped"} and len(texts) == 1


async def test_a_sent_invoice_is_texted_with_its_pay_link_and_reports_come_back(client, principal, texts, monkeypatch):
    async def no_pay_request(*_a, **_k):
        return ""

    monkeypatch.setattr(main_mod.pay_requests, "start", no_pay_request)
    c = (await client.post("/customers", json={"name": "Otieno", "phone": "0722 000 111"})).json()
    assert c["phone"] == "0722 000 111"
    inv = (await client.post("/invoices", json={"customer_id": c["id"], "currency": "KES", "lines": [{"description": "Work", "quantity": 1, "unit_price_cents": 50_000}]})).json()
    assert (await client.post(f"/invoices/{inv['id']}/sms", json={})).status_code == 400, "a draft isn't texted"
    await client.patch(f"/invoices/{inv['id']}/status", json={"status": "sent"})

    async def link(*_a, **_k):
        return "https://checkout.paystack.com/abc"

    async def paystack(org_id, provider):
        return {"secret_key": "sk"} if provider == "paystack" else {}

    monkeypatch.setattr(main_mod, "start_paystack_checkout", link)
    monkeypatch.setattr(sms, "get_integration_config", paystack)
    r = await client.post(f"/invoices/{inv['id']}/sms", json={})
    assert r.status_code == 200 and r.json() == {"sent_to": "+254722000111"}
    _, text = texts[-1]
    assert text == f"Duka: invoice {inv['number']} for KES 500.00. Pay here: https://checkout.paystack.com/abc"
    assert (await client.post(f"/invoices/{inv['id']}/sms", json={})).status_code == 409, "once per number"
    assert (await client.post(f"/invoices/{inv['id']}/sms", json={"phone": "12"})).status_code == 422

    report = await client.post(
        f"/external/webhooks/africastalking?org={principal.org_id}",
        content=f"id=ATPid_{len(texts)}&status=Success&phoneNumber=%2B254722000111",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    assert report.status_code == 200


async def test_rent_due_today_is_texted_to_the_tenant_once(client, principal, kernel_auth_header, texts):
    c = (await client.post("/customers", json={"name": "Wanjiru", "phone": "0712 345 678"})).json()
    inv = (await client.post("/invoices", json={"customer_id": c["id"], "currency": "KES", "lines": [{"description": "Rent", "quantity": 1, "unit_price_cents": 2_500_000}]})).json()
    await client.patch(f"/invoices/{inv['id']}/status", json={"status": "sent"})
    hook = "/internal/webhooks/rent-billed"
    for n in range(2):  # the same bill told twice (a resent event, a second event): one text
        event = {"id": f"evt-rent-{n}", "org_id": principal.org_id, "payload": {"invoice_id": inv["id"]}}
        assert (await client.post(hook, json=event, headers=kernel_auth_header)).status_code == 204
    assert texts == [("+254712345678", "Duka: rent due today for KES 25,000.00.")]

    texts.state["config"] = {}  # no SMS connected: nothing, and no error
    event = {"id": "evt-rent-x", "org_id": principal.org_id, "payload": {"invoice_id": inv["id"]}}
    assert (await client.post(hook, json=event, headers=kernel_auth_header)).status_code == 204


async def test_till_receipt_by_text(client, texts, monkeypatch):
    async def no_vat(org_id):
        return {"vat_registered": False}

    async def nothing(*_a, **_k):
        return None

    import friday_common.etims.kernel as etims_kernel

    monkeypatch.setattr(main_mod, "get_etims_config", no_vat)
    monkeypatch.setattr(etims_kernel, "get_etims_config", no_vat)
    monkeypatch.setattr("app.events.publish_event", nothing)
    sale = {"client_sale_id": "abcd1234-0000-0000-0000-000000000001", "currency": "KES", "amount_cents": 25_000,
            "method": "cash", "lines": [{"description": "Tea", "quantity": 1, "unit_price_cents": 25_000}]}
    assert (await client.post("/pos/sales", json=sale)).status_code == 201
    r = await client.post("/pos/sales/ABCD1234/sms", json={"phone": "0712345678"})
    assert r.status_code == 200, r.text
    assert texts[-1] == ("+254712345678", "Duka: receipt ABCD1234, KES 250.00. Thank you!")
    assert (await client.post("/pos/sales/ZZZZ9999/sms", json={"phone": "0712345678"})).status_code == 404
    assert (await client.post("/pos/sales/ABCD1234/sms", json={"phone": "nope"})).status_code == 422


async def test_kernel_texts_sign_in_codes_through_the_business_sms(client, principal, kernel_auth_header, texts):
    hook = "/internal/sign-in-code"
    body = {"org_id": principal.org_id, "phone": "+254712345678", "text": "Your Friday sign-in code is 482913. It works for 10 minutes."}
    assert (await client.post(hook, json=body)).status_code == 401, "kernel only"
    r = await client.post(hook, json=body, headers=kernel_auth_header)
    assert r.json() == {"sms": "sent"} and texts[-1] == ("+254712345678", "Duka: " + body["text"])
    # Every code is its own text (no dedupe), and a bad number costs nothing.
    assert (await client.post(hook, json=body, headers=kernel_auth_header)).json() == {"sms": "sent"} and len(texts) == 2
    assert (await client.post(hook, json={**body, "phone": "0200 000"}, headers=kernel_auth_header)).json() == {"sms": "bad_phone"}
    texts.state["config"] = {}
    assert (await client.post(hook, json=body, headers=kernel_auth_header)).json() == {"sms": "not_connected"}
