"""Paystack inside Friday (plan 15.3): POS checkout, invoice pay links,
the signed webhook and the till's status poll. Never calls Paystack: the
provider is replaced by a fake that answers initialize and verify."""

import hashlib
import hmac
import json
from dataclasses import replace

import pytest

from app.main import _verify_gap as real_verify_gap
from app.paystack_pay import method_for, parse_debt_reference, parse_reference

SECRET = "sk_test_abc"


async def _config(org_id, provider):
    return {"secret_key": SECRET} if provider == "paystack" else {}


@pytest.fixture
def paystack(monkeypatch):
    """A fake Paystack: `verified` is what verify answers per reference."""
    state = {"verified": {}, "started": [], "refunds": [], "prompts": []}

    class FakePaystack:
        def __init__(self, config):
            assert config["secret_key"] == SECRET

        async def create_payment_intent(self, amount_cents, currency, metadata):
            state["started"].append((amount_cents, currency, metadata))
            return {"id": metadata["reference"], "redirect_url": f"https://checkout.paystack.com/{metadata['reference']}"}

        async def charge_mobile_money(self, amount_cents, currency, email, phone, provider, reference):
            state["prompts"].append((amount_cents, currency, email, phone, provider, reference))
            return {"status": "pay_offline", "display_text": "Please complete authorization on your phone"}

        async def refund(self, reference, amount_cents=None):
            state["refunds"].append((reference, amount_cents))
            return {"status": True}

        def verify_webhook_signature(self, payload, signature):
            # The real check: only the API calls are faked.
            from friday_common.integrations import PaystackProvider as Real

            return Real({"secret_key": SECRET}).verify_webhook_signature(payload, signature)

        async def verify(self, reference):
            state.setdefault("verify_calls", []).append(reference)
            return state["verified"].get(reference, {"status": "abandoned", "amount": 0, "currency": "", "channel": ""})

    monkeypatch.setattr("app.paystack_pay.get_integration_config", _config)
    monkeypatch.setattr("app.paystack_pay.PaystackProvider", FakePaystack)
    monkeypatch.setattr("app.webhooks.get_integration_config", _config)
    monkeypatch.setattr("app.webhooks.PaystackProvider", FakePaystack)
    # Each test polls back to back; the pause between checks is tested below.
    monkeypatch.setattr("app.main._verify_gap", lambda age: 0)
    monkeypatch.setattr("app.paystack_pay.LINK_CHECK_GAPS", (0, 0))
    return state


def _sale(cents=1000):
    return {
        "lines": [{"description": "Rice", "quantity": 1, "unit_price_cents": cents}],
        "amount_cents": cents,
        "currency": "KES",
    }


def _signed(body: dict) -> tuple[bytes, dict]:
    raw = json.dumps(body).encode()
    sig = hmac.new(SECRET.encode(), raw, hashlib.sha512).hexdigest()
    return raw, {"x-paystack-signature": sig, "content-type": "application/json"}


async def _start_sale(client, paystack, cents=1000) -> tuple[str, str]:
    r = await client.post("/pos/sales/pay-with-paystack", json=_sale(cents))
    assert r.status_code == 201, r.text
    reference = paystack["started"][-1][2]["reference"]
    return r.json()["invoice_id"], reference


def test_reference_and_channel_mapping():
    org = "11111111-1111-1111-1111-111111111111"
    inv = "22222222-2222-2222-2222-222222222222"
    assert parse_reference(f"{org}.{inv}.0a1b2c3d") == (org, inv)
    assert parse_reference("T123456789") is None
    assert parse_reference(f"{org}.{inv}.0a1b2c3d.extra") is None
    assert method_for("mobile_money") == "mpesa"
    assert method_for("card") == "card"
    assert method_for("bank_transfer") == "bank_transfer"


async def test_pos_paystack_needs_a_connected_account(client):
    r = await client.post("/pos/sales/pay-with-paystack", json=_sale())
    assert r.status_code == 400


async def test_pos_sale_waits_until_paystack_says_paid(client, principal, paystack):
    invoice_id, reference = await _start_sale(client, paystack)
    amount, currency, _ = paystack["started"][-1]
    assert (amount, currency) == (1000, "KES")
    assert parse_reference(reference) == (principal.org_id, invoice_id)

    # Not paid yet: the poll asks Paystack and the sale stays pending.
    assert (await client.get(f"/pos/sales/{invoice_id}/status")).json()["status"] == "pending"

    paystack["verified"][reference] = {"status": "success", "amount": 1000, "currency": "KES", "channel": "mobile_money"}
    assert (await client.get(f"/pos/sales/{invoice_id}/status")).json()["status"] == "paid"
    inv = (await client.get(f"/invoices/{invoice_id}")).json()
    assert [(p["method"], p["amount_cents"]) for p in inv["payments"]] == [("mpesa", 1000)]


@pytest.mark.parametrize(
    "answer",
    [
        {"status": "success", "amount": 999, "currency": "KES", "channel": "card"},  # short
        {"status": "success", "amount": 1000, "currency": "USD", "channel": "card"},  # wrong currency
        {"status": "failed", "amount": 1000, "currency": "KES", "channel": "card"},
    ],
)
async def test_a_wrong_or_failed_payment_leaves_the_sale_unpaid(client, paystack, answer):
    invoice_id, reference = await _start_sale(client, paystack)
    paystack["verified"][reference] = answer
    assert (await client.get(f"/pos/sales/{invoice_id}/status")).json()["status"] == "pending"


async def test_webhook_checks_the_signature_then_settles_once(client, paystack):
    invoice_id, reference = await _start_sale(client, paystack)
    paystack["verified"][reference] = {"status": "success", "amount": 1000, "currency": "KES", "channel": "card"}
    body = {"event": "charge.success", "data": {"reference": reference, "amount": 1000}}

    raw, headers = _signed(body)
    bad = dict(headers, **{"x-paystack-signature": "0" * 128})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=bad)).status_code == 400
    missing = {"content-type": "application/json"}
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=missing)).status_code == 400
    assert (await client.get(f"/pos/sales/{invoice_id}/status")).json()["status"] == "paid"  # poll settles anyway

    # A replayed webhook (and further polls) record nothing more.
    for _ in range(2):
        assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    inv = (await client.get(f"/invoices/{invoice_id}")).json()
    assert [(p["method"], p["amount_cents"]) for p in inv["payments"]] == [("card", 1000)]


async def test_webhook_alone_settles_a_sale(client, paystack):
    invoice_id, reference = await _start_sale(client, paystack)
    paystack["verified"][reference] = {"status": "success", "amount": 1000, "currency": "KES", "channel": "card"}
    raw, headers = _signed({"event": "charge.success", "data": {"reference": reference}})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    inv = (await client.get(f"/invoices/{invoice_id}")).json()
    assert inv["status"] == "paid"


async def test_webhook_ignores_references_that_are_not_ours(client, paystack):
    raw, headers = _signed({"event": "charge.success", "data": {"reference": "T123"}})
    r = await client.post("/external/webhooks/paystack", content=raw, headers=headers)
    assert r.status_code == 200 and "ignored" in r.json()


async def test_invoice_pay_link_takes_the_balance(client, paystack):
    inv = (
        await client.post(
            "/invoices",
            json={"currency": "KES", "lines": [{"description": "Consulting", "quantity": 1, "unit_price_cents": 5000}]},
        )
    ).json()
    await client.post(f"/invoices/{inv['id']}/payments", json={"amount_cents": 2000, "method": "cash"})

    r = await client.post(f"/invoices/{inv['id']}/paystack-link")
    assert r.status_code == 201, r.text
    assert r.json()["redirect_url"].startswith("https://checkout.paystack.com/")
    amount, _, meta = paystack["started"][-1]
    assert amount == 3000

    paystack["verified"][meta["reference"]] = {"status": "success", "amount": 3000, "currency": "KES", "channel": "card"}
    raw, headers = _signed({"event": "charge.success", "data": {"reference": meta["reference"]}})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    out = (await client.get(f"/invoices/{inv['id']}")).json()
    assert out["status"] == "paid"
    assert sorted(p["method"] for p in out["payments"]) == ["card", "cash"]


async def test_a_paid_invoice_gets_no_link(client, paystack):
    inv = (await client.post("/invoices", json={})).json()
    assert (await client.post(f"/invoices/{inv['id']}/paystack-link")).status_code == 400


async def test_a_till_chooses_its_payment_methods(client, as_principal, principal, a_till):
    as_principal(replace(principal, role="admin"))
    r = await client.patch(f"/pos/registers/{a_till}", json={"payment_methods": ["cash", "paystack"]})
    assert r.status_code == 200 and r.json()["payment_methods"] == ["cash", "paystack"]
    assert (await client.patch(f"/pos/registers/{a_till}", json={"payment_methods": ["bitcoin"]})).status_code == 422
    # Renaming leaves the methods alone; null goes back to the business's list.
    r = await client.patch(f"/pos/registers/{a_till}", json={"name": "Front"})
    assert r.json()["payment_methods"] == ["cash", "paystack"]
    r = await client.patch(f"/pos/registers/{a_till}", json={"payment_methods": None})
    assert r.json()["payment_methods"] is None


def _paid(paystack, reference, amount, channel="card", currency="KES"):
    paystack["verified"][reference] = {"status": "success", "amount": amount, "currency": currency, "channel": channel}


async def test_split_sale_cash_at_the_till_and_paystack_the_rest(client, paystack):
    body = dict(_sale(1000), payments=[{"method": "cash", "amount_cents": 400}])
    r = await client.post("/pos/sales/pay-with-paystack", json=body)
    assert r.status_code == 201, r.text
    invoice_id = r.json()["invoice_id"]
    amount, _, meta = paystack["started"][-1]
    assert amount == 600

    _paid(paystack, meta["reference"], 1000)  # the whole sale again: wrong amount, not taken
    assert (await client.get(f"/pos/sales/{invoice_id}/status")).json()["status"] == "pending"
    _paid(paystack, meta["reference"], 600, channel="mobile_money")
    assert (await client.get(f"/pos/sales/{invoice_id}/status")).json()["status"] == "paid"
    inv = (await client.get(f"/invoices/{invoice_id}")).json()
    assert sorted((p["method"], p["amount_cents"]) for p in inv["payments"]) == [("cash", 400), ("mpesa", 600)]


async def test_split_parts_must_leave_something_for_paystack(client, paystack):
    for payments in ([{"method": "cash", "amount_cents": 1000}], [{"method": "pesapal", "amount_cents": 100}]):
        r = await client.post("/pos/sales/pay-with-paystack", json=dict(_sale(1000), payments=payments))
        assert r.status_code == 422, r.text


async def test_cancel_a_waiting_sale_hands_back_the_cash(client, paystack):
    body = dict(_sale(1000), payments=[{"method": "cash", "amount_cents": 300}])
    invoice_id = (await client.post("/pos/sales/pay-with-paystack", json=body)).json()["invoice_id"]
    r = await client.post(f"/pos/sales/{invoice_id}/cancel")
    assert r.json() == {"invoice_id": invoice_id, "status": "void", "returned_cents": 300}
    inv = (await client.get(f"/invoices/{invoice_id}")).json()
    assert inv["status"] == "void" and inv["payments"] == []

    # The customer pays anyway: it goes straight back.
    reference = paystack["started"][-1][2]["reference"]
    _paid(paystack, reference, 700)
    raw, headers = _signed({"event": "charge.success", "data": {"reference": reference}})
    await client.post("/external/webhooks/paystack", content=raw, headers=headers)
    assert paystack["refunds"] == [(reference, 700)]


async def test_cancel_keeps_a_sale_that_was_paid(client, paystack):
    invoice_id, reference = await _start_sale(client, paystack)
    _paid(paystack, reference, 1000)
    r = await client.post(f"/pos/sales/{invoice_id}/cancel")
    assert r.json()["status"] == "paid"


async def test_a_return_of_a_paystack_sale_is_refunded_through_paystack(client, paystack):
    invoice_id, reference = await _start_sale(client, paystack, cents=1000)
    _paid(paystack, reference, 1000, channel="mobile_money")
    await client.get(f"/pos/sales/{invoice_id}/status")
    number = (await client.get(f"/invoices/{invoice_id}")).json()["number"]

    r = await client.post(f"/pos/sales/{number}/return", json={"client_return_id": "r1"})
    assert r.status_code == 201, r.text
    assert paystack["refunds"] == [(reference, 1000)]
    assert [(p["method"], p["amount_cents"]) for p in r.json()["payments"]] == [("mpesa", -1000)]
    # Sent again: the same return, no second refund.
    await client.post(f"/pos/sales/{number}/return", json={"client_return_id": "r1"})
    assert len(paystack["refunds"]) == 1


async def test_a_return_of_a_split_sale_refunds_paystack_first_then_the_drawer(client, paystack):
    body = dict(
        _sale(1000),
        lines=[{"description": "Rice", "quantity": 2, "unit_price_cents": 500}],
        payments=[{"method": "cash", "amount_cents": 400}],
    )
    invoice_id = (await client.post("/pos/sales/pay-with-paystack", json=body)).json()["invoice_id"]
    reference = paystack["started"][-1][2]["reference"]
    _paid(paystack, reference, 600)
    await client.get(f"/pos/sales/{invoice_id}/status")
    sale = (await client.get(f"/invoices/{invoice_id}")).json()
    line_id = next(x["id"] for x in sale["lines"] if x["description"] == "Rice")

    one = {"lines": [{"line_id": line_id, "quantity": 1}]}
    first = await client.post(f"/pos/sales/{sale['number']}/return", json=one)
    assert [(p["method"], p["amount_cents"]) for p in first.json()["payments"]] == [("card", -500)]
    second = await client.post(f"/pos/sales/{sale['number']}/return", json=one)
    got = sorted((p["method"], p["amount_cents"]) for p in second.json()["payments"])
    assert got == [("card", -100), ("refund", -400)]
    assert paystack["refunds"] == [(reference, 500), (reference, 100)]


def _credit(name, cents=100000):
    return {
        "client_sale_id": f"guss:{name}:{cents}",
        "channel": "guss",
        "currency": "KES",
        "amount_cents": cents,
        "lines": [{"description": "Rice", "quantity": 1, "unit_price_cents": cents}],
        "on_credit": True,
        "customer_name": name,
    }


async def test_a_debt_link_settles_the_oldest_sales_once(client, principal, paystack, monkeypatch):
    async def no_vat(org_id):
        return {"vat_registered": False}

    monkeypatch.setattr("app.main.get_etims_config", no_vat)
    await client.post("/pos/sales", json=_credit("Achieng", 1000))
    await client.post("/pos/sales", json=_credit("Achieng", 500))
    r = await client.post("/pos/debts/paystack-link", json={"customer_name": "achieng"})
    assert r.status_code == 201, r.text
    link = r.json()
    assert (link["owed_cents"], link["currency"]) == (1500, "KES")
    assert paystack["started"][-1][0] == 1500
    org, _ = parse_debt_reference(link["reference"])
    assert org == principal.org_id

    check = f"/pos/debts/paystack-link/{link['reference']}"
    assert (await client.get(check)).json()["status"] == "abandoned"
    _paid(paystack, link["reference"], 1500, channel="mobile_money")
    paid = (await client.get(check)).json()
    assert (paid["status"], paid["paid_cents"], paid["method"]) == ("paid", 1500, "mpesa")
    # The webhook and further checks record nothing more.
    raw, headers = _signed({"event": "charge.success", "data": {"reference": link["reference"]}})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    asked = len(paystack["verify_calls"])
    again = (await client.get(check)).json()
    assert (again["paid_cents"], again["method"]) == (1500, "mpesa")
    assert len(paystack["verify_calls"]) == asked, "a recorded link doesn't ask Paystack again"
    assert (await client.get("/pos/debts", params={"customer": "Achieng"})).json() == []


async def test_guss_checking_a_pay_link_often_asks_paystack_rarely(client, paystack, monkeypatch):
    from app import paystack_pay

    async def no_vat(org_id):
        return {"vat_registered": False}

    monkeypatch.setattr("app.main.get_etims_config", no_vat)
    monkeypatch.setattr(paystack_pay, "LINK_CHECK_GAPS", (60, 900))
    await client.post("/pos/sales", json=_credit("Wanjiru", 700))
    link = (await client.post("/pos/debts/paystack-link", json={"customer_name": "Wanjiru"})).json()
    check = f"/pos/debts/paystack-link/{link['reference']}"
    for _ in range(5):  # Guss every 30 s, or faster
        assert (await client.get(check)).status_code == 200
    assert paystack["verify_calls"].count(link["reference"]) == 1
    # Paid meanwhile (the webhook records it): the next check says so without asking.
    _paid(paystack, link["reference"], 700)
    raw, headers = _signed({"event": "charge.success", "data": {"reference": link["reference"]}})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    assert (await client.get(check)).json()["status"] == "paid"


async def test_an_event_for_a_business_without_paystack_is_acknowledged(client, monkeypatch):
    async def not_connected(org_id, provider):
        return {}

    monkeypatch.setattr("app.webhooks.get_integration_config", not_connected)
    org = "11111111-1111-1111-1111-111111111111"
    raw, headers = _signed({"event": "charge.success", "data": {"reference": f"{org}.{org}.0a1b2c3d"}})
    r = await client.post("/external/webhooks/paystack", content=raw, headers=headers)
    assert r.status_code == 200 and "ignored" in r.json()  # a 400 has Paystack retry for 72 hours


async def test_no_debt_link_for_someone_who_owes_nothing(client, paystack):
    assert (await client.post("/pos/debts/paystack-link", json={"customer_name": "Nobody"})).status_code == 404
    other = "11111111-1111-1111-1111-111111111111.debt-22222222-2222-2222-2222-222222222222.0a1b2c3d"
    assert (await client.get(f"/pos/debts/paystack-link/{other}")).status_code == 404


async def test_mpesa_prompt_goes_to_the_customers_phone_without_a_page(client, principal, paystack):
    r = await client.post("/pos/sales/pay-with-paystack", json=dict(_sale(1000), phone="0712 345 678"))
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["redirect_url"] == "" and "phone" in out["prompt"]
    amount, currency, email, phone, provider, reference = paystack["prompts"][-1]
    assert (amount, currency, phone, provider) == (1000, "KES", "+254712345678", "mpesa")
    assert email == principal.email  # no receipt address set: the person at the till
    assert paystack["started"] == []  # no checkout page

    _paid(paystack, reference, 1000, channel="mobile_money")
    assert (await client.get(f"/pos/sales/{out['invoice_id']}/status")).json()["status"] == "paid"


async def test_an_invoice_is_prompted_to_the_payers_phone(client, principal, paystack):
    """Rent or a restaurant bill: the prompt for the balance, to the phone on file."""
    c = (await client.post("/customers", json={"name": "Wanjiru", "phone": "0712 345 678"})).json()
    inv = (await client.post("/invoices", json={"customer_id": c["id"], "currency": "KES", "lines": [{"description": "Rent", "quantity": 1, "unit_price_cents": 2_500_000}]})).json()
    assert (await client.post(f"/invoices/{inv['id']}/mpesa-prompt", json={})).status_code == 400, "a draft isn't prompted"
    await client.patch(f"/invoices/{inv['id']}/status", json={"status": "sent"})
    r = await client.post(f"/invoices/{inv['id']}/mpesa-prompt", json={})
    assert r.status_code == 200, r.text
    assert r.json()["sent_to"] == "+254712345678" and r.json()["amount_cents"] == 2_500_000
    amount, currency, _email, phone, provider, reference = paystack["prompts"][-1]
    assert (amount, currency, phone, provider) == (2_500_000, "KES", "+254712345678", "mpesa")
    assert (await client.post(f"/invoices/{inv['id']}/mpesa-prompt", json={"phone": "12"})).status_code == 422

    # Paid on the phone: Paystack's webhook settles it like a till's prompt.
    _paid(paystack, reference, 2_500_000, channel="mobile_money")
    raw, headers = _signed({"event": "charge.success", "data": {"reference": reference, "amount": 2_500_000}})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    assert (await client.get(f"/invoices/{inv['id']}")).json()["status"] == "paid"


async def test_a_bad_phone_number_is_refused(client, paystack):
    r = await client.post("/pos/sales/pay-with-paystack", json=dict(_sale(1000), phone="12345"))
    assert r.status_code == 422


async def test_receipts_go_to_the_business_address_when_set(client, paystack, monkeypatch):
    async def config(org_id, provider):
        return {"secret_key": SECRET, "receipt_email": "sales@duka.test"}

    monkeypatch.setattr("app.paystack_pay.get_integration_config", config)
    await client.post("/pos/sales/pay-with-paystack", json=dict(_sale(1000), phone="0712345678"))
    assert paystack["prompts"][-1][2] == "sales@duka.test"
    await client.post("/pos/sales/pay-with-paystack", json=_sale(1000))
    assert paystack["started"][-1][2]["email"] == "sales@duka.test"
    # A customer's own email still wins.
    await client.post("/pos/sales/pay-with-paystack", json=dict(_sale(1000), email="amina@example.test"))
    assert paystack["started"][-1][2]["email"] == "amina@example.test"


async def test_guss_sends_an_mpesa_prompt_for_a_scanned_basket_once(client, paystack):
    body = dict(_sale(1000), phone="0712345678", channel="guss", client_sale_id="guss:7f1c")
    r = await client.post("/pos/sales/pay-with-paystack", json=body)
    assert r.status_code == 201, r.text
    first = r.json()
    # A retry (the reply was lost) sends no second prompt.
    again = await client.post("/pos/sales/pay-with-paystack", json=body)
    assert again.json()["invoice_id"] == first["invoice_id"]
    assert len(paystack["prompts"]) == 1
    _paid(paystack, paystack["prompts"][-1][5], 1000, channel="mobile_money")
    assert (await client.get(f"/pos/sales/{first['invoice_id']}/status")).json()["status"] == "paid"
    from datetime import UTC, datetime

    today = datetime.now(UTC).date().isoformat()
    guss_sales = (await client.get(f"/pos/sales?day={today}&channel=guss")).json()
    assert [(x["channel"], x["status"]) for x in guss_sales] == [("guss", "paid")], "filed as a Guss sale"


async def test_the_till_poll_asks_paystack_on_a_schedule_not_every_poll(client, paystack, monkeypatch):
    from app import main as main_mod

    monkeypatch.setattr(main_mod, "_verify_gap", real_verify_gap)
    invoice_id, reference = await _start_sale(client, paystack)
    for _ in range(5):
        assert (await client.get(f"/pos/sales/{invoice_id}/status")).json()["status"] == "pending"
    assert paystack["verify_calls"].count(reference) == 1
    assert [main_mod._verify_gap(a) for a in (10, 300, 900)] == [5, 15, 60]


async def test_an_event_that_isnt_fridays_goes_on_only_to_the_business_it_belongs_to(client, monkeypatch):
    """Paystack allows one webhook URL per account: a business whose account
    also serves its website lists that site, and only events signed with
    that business's own key are passed on."""
    sent = []

    async def configs(provider):
        assert provider == "paystack"
        return [
            {"org_id": "other", "config": {"secret_key": "sk_test_someone_else", "forward_to": "https://elsewhere.example/hook"}},
            {"org_id": "mine", "config": {"secret_key": SECRET, "forward_to": "https://shop.example/paystack-hook"}},
        ]

    monkeypatch.setattr("app.webhooks.forwarding_configs", configs)
    monkeypatch.setattr("app.webhooks.forward_in_background", lambda urls, method, body, headers: sent.append((urls, headers["x-paystack-signature"])))
    raw, headers = _signed({"event": "charge.success", "data": {"reference": "website-order-42"}})
    r = await client.post("/external/webhooks/paystack", content=raw, headers=headers)
    assert r.status_code == 200 and r.json() == {"ignored": "not a Friday reference"}
    assert sent == [(["https://shop.example/paystack-hook"], headers["x-paystack-signature"])]

    sent.clear()
    forged = {**headers, "x-paystack-signature": "0" * 128}
    await client.post("/external/webhooks/paystack", content=raw, headers=forged)
    assert sent == []


async def test_an_online_shop_order_is_paid_like_a_till_sale(client, principal, as_principal, paystack, monkeypatch):
    """Commerce slice 3: the kernel sends the order Inventory stored; the
    shopper pays on the business's Paystack; settling publishes the sale
    (stock, books) with the order id so Inventory marks it paid."""
    from friday_common import Principal

    async def no_vat(org_id):
        return {"vat_registered": False}

    events = []

    async def capture(event_type, org_id, payload, **kw):
        events.append((event_type, payload))

    monkeypatch.setattr("app.main.get_etims_config", no_vat)
    monkeypatch.setattr("app.events.publish_event", capture)
    order_id = "11111111-2222-3333-4444-555555555555"
    body = {
        "order_id": order_id,
        "number": "W1A2B3C4D",
        "total_cents": 70000,
        "currency": "KES",
        "email": "",
        "fallback_email": "owner@duka.test",
        "lines": [{"product_id": "66666666-7777-8888-9999-000000000000", "name": "Tea 500g", "variant_name": "", "quantity": 2, "unit_price_cents": 35000}],
    }
    assert (await client.post("/shop/checkout", json=body)).status_code == 403, "staff sessions can't"
    as_principal(Principal(user_id="shop:k1", org_id=principal.org_id, role="shop", email="", via="shop"))
    assert (await client.post("/shop/checkout", json={**body, "total_cents": 1})).status_code == 422, "total must match the lines"

    r = await client.post("/shop/checkout", json=body)
    assert r.status_code == 201, r.text
    assert r.json()["redirect_url"].startswith("https://checkout.paystack.com/") and r.json()["invoice_number"] == "WEB-W1A2B3C4D"
    amount, currency, meta = paystack["started"][-1]
    assert (amount, currency, meta["email"]) == (70000, "KES", "owner@duka.test")
    # Abandoned and retried: the same invoice, a fresh reference.
    again = await client.post("/shop/checkout", json=body)
    assert again.json()["invoice_number"] == "WEB-W1A2B3C4D" and paystack["started"][-1][2]["reference"] != meta["reference"]

    reference = paystack["started"][-1][2]["reference"]
    paystack["verified"][reference] = {"status": "success", "amount": 70000, "currency": "KES", "channel": "mobile_money"}
    raw, headers = _signed({"event": "charge.success", "data": {"reference": reference}})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    sale = [p for t, p in events if t == "invoicing.pos_sale.recorded"]
    assert sale and sale[0]["shop_order_id"] == order_id and sale[0]["lines"][0]["quantity"] == 2
    assert (await client.post("/shop/checkout", json=body)).status_code == 409, "already paid"

    # Cancelled and refunded from Online orders: Paystack gives it back.
    as_principal(principal)
    r = await client.post("/pos/sales/WEB-W1A2B3C4D/return", json={"client_return_id": "shop-y"})
    assert r.status_code == 201, r.text
    assert paystack["refunds"] and paystack["refunds"][-1][1] == 70000


async def test_an_online_order_paid_on_collection(client, principal, as_principal, paystack, monkeypatch):
    from friday_common import Principal

    async def no_vat(org_id):
        return {"vat_registered": False}

    events = []

    async def capture(event_type, org_id, payload, **kw):
        events.append((event_type, payload))

    monkeypatch.setattr("app.main.get_etims_config", no_vat)
    monkeypatch.setattr("app.events.publish_event", capture)
    order = {
        "order_id": "22222222-3333-4444-5555-666666666666",
        "number": "W9",
        "total_cents": 48000,
        "currency": "KES",
        "lines": [{"product_id": "66666666-7777-8888-9999-000000000000", "name": "Rice 2kg", "quantity": 1, "unit_price_cents": 48000}],
    }
    # The shopper started paying online and gave up.
    as_principal(Principal(user_id="shop:k1", org_id=principal.org_id, role="shop", email="", via="shop"))
    started = await client.post("/shop/checkout", json={**order, "fallback_email": "o@duka.test"})
    assert started.status_code == 201
    as_principal(principal)
    assert (await client.post("/shop/collect", json={**order, "method": "bitcoin"})).status_code == 422
    r = await client.post("/shop/collect", json={**order, "method": "cash"})
    assert r.status_code == 201 and r.json()["invoice_number"] == "WEB-W9", "the same invoice, not a second one"
    sale = [p for t, p in events if t == "invoicing.pos_sale.recorded"]
    assert len(sale) == 1 and sale[0]["shop_order_id"] == order["order_id"]
    assert (await client.post("/shop/collect", json={**order, "method": "cash"})).status_code == 409

    # Cancelled after all: returned like a till sale, the cash comes back.
    r = await client.post("/pos/sales/WEB-W9/return", json={"client_return_id": "shop-x"})
    assert r.status_code == 201, r.text
    assert sum(p["amount_cents"] for p in r.json()["payments"]) == -48000


async def test_a_signed_transfer_event_goes_to_minions(client, paystack, principal, monkeypatch):
    """A Minions payout's transfer.* event is passed on (Minions asks
    Paystack what happened); an unsigned one is not."""
    sent = []

    async def fake_publish(event_type, org_id, payload, **_):
        sent.append((event_type, org_id, payload))

    monkeypatch.setattr("app.webhooks.publish_event", fake_publish)
    reference = f"{principal.org_id.replace('-', '')}-0123456789abcdef"
    raw, headers = _signed({"event": "transfer.success", "data": {"reference": reference}})
    bad = dict(headers, **{"x-paystack-signature": "0" * 128})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=bad)).status_code == 200
    assert sent == []
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    assert sent == [("invoicing.paystack.transfer", principal.org_id, {"reference": reference, "event": "transfer.success"})]


async def test_a_donation_is_paid_without_vat_on_channel_donation(client, principal, as_principal, paystack, monkeypatch):
    """A gift from the website: one Donation line, no VAT even for a
    VAT-registered business, and the paid event says channel "donation" so
    Accounting books it under Donations."""
    from friday_common import Principal

    async def vat(org_id):
        return {"vat_registered": True, "default_code": "B", "rates": [{"code": "B", "rate_bp": 1600}]}

    events = []

    async def capture(event_type, org_id, payload, **kw):
        events.append((event_type, payload))

    monkeypatch.setattr("app.main.get_etims_config", vat)
    monkeypatch.setattr("app.events.publish_event", capture)
    body = {
        "order_id": "33333333-4444-5555-6666-777777777777",
        "number": "D1A2B3C4D",
        "total_cents": 100000,
        "currency": "KES",
        "fallback_email": "owner@cause.test",
        "donation": True,
        "lines": [{"product_id": None, "name": "Donation", "variant_name": "", "quantity": 1, "unit_price_cents": 100000}],
    }
    as_principal(Principal(user_id="shop:k1", org_id=principal.org_id, role="shop", email="", via="shop"))
    r = await client.post("/shop/checkout", json=body)
    assert r.status_code == 201, r.text
    reference = paystack["started"][-1][2]["reference"]
    paystack["verified"][reference] = {"status": "success", "amount": 100000, "currency": "KES", "channel": "card"}
    raw, headers = _signed({"event": "charge.success", "data": {"reference": reference}})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    paid = [p for t, p in events if t == "invoicing.invoice.paid"]
    assert paid and paid[0]["channel"] == "donation" and paid[0]["vat_cents"] == 0
    sale = [p for t, p in events if t == "invoicing.pos_sale.recorded"]
    assert sale and sale[0]["shop_order_id"] == body["order_id"] and sale[0]["lines"] == []


async def test_return_page_shows_what_paystack_says(client, principal, paystack, monkeypatch):
    """The /paid page never claims a payment: cancelled or failed shows as
    failed, an M-Pesa prompt still waiting as pending, and only Paystack's
    own success settles the invoice."""
    inv = (
        await client.post(
            "/invoices",
            json={"currency": "KES", "lines": [{"description": "Order", "quantity": 1, "unit_price_cents": 5000}]},
        )
    ).json()
    assert (await client.post(f"/invoices/{inv['id']}/paystack-link")).status_code == 201
    ref = paystack["started"][-1][2]["reference"]
    checks: dict = {}
    monkeypatch.setattr("app.webhooks._last_return_check", checks)

    async def status():
        checks.clear()  # skip the few-seconds pause between provider checks
        r = await client.get("/external/webhooks/return-status", params={"o": principal.org_id, "i": inv["id"]})
        assert r.status_code == 200, r.text
        return r.json()["status"]

    assert await status() == "failed"  # abandoned: the shopper went back without paying
    paystack["verified"][ref] = {"status": "ongoing", "amount": 0, "currency": "", "channel": ""}
    assert await status() == "pending"  # M-Pesa prompt not answered yet
    paystack["verified"][ref] = {"status": "failed", "amount": 0, "currency": "", "channel": ""}
    assert await status() == "failed"  # card declined
    assert (await client.get(f"/invoices/{inv['id']}")).json()["status"] != "paid"
    paystack["verified"][ref] = {"status": "success", "amount": 5000, "currency": "KES", "channel": "card"}
    assert await status() == "paid"
    assert (await client.get(f"/invoices/{inv['id']}")).json()["status"] == "paid"


async def test_return_status_answers_nothing_for_unknown_ids(client, principal, paystack):
    import uuid as _uuid

    for o, i in [("x", "y"), (principal.org_id, str(_uuid.uuid4())), (str(_uuid.uuid4()), str(_uuid.uuid4()))]:
        r = await client.get("/external/webhooks/return-status", params={"o": o, "i": i})
        assert r.status_code == 404


async def test_a_hospitality_bill_paid_by_mpesa_prompt_closes_when_paystack_says_paid(client, paystack):
    """The bill's ref rides on the pending sale, so the confirmation later
    still tells Hospitality (invoicing.bill.paid), once."""
    from sqlalchemy import text

    from friday_common.db import make_engine
    from friday_common.settings import get_settings

    ref = "hospitality:booking:0b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9"
    r = await client.post("/pos/sales/pay-with-paystack", json={**_sale(), "bill_ref": ref})
    invoice_id, reference = r.json()["invoice_id"], paystack["started"][-1][2]["reference"]

    async def announced():
        async with make_engine().connect() as conn:
            rows = await conn.execute(
                text(f'SELECT payload FROM "{get_settings().db_schema}".event_outbox WHERE type = :t'), {"t": "invoicing.bill.paid"}
            )
            return [p for (p,) in rows if (p if isinstance(p, dict) else json.loads(p))["bill_ref"] == ref]

    assert await announced() == []  # not paid yet
    paystack["verified"][reference] = {"status": "success", "amount": 1000, "currency": "KES", "channel": "mobile_money"}
    for _ in range(2):
        assert (await client.get(f"/pos/sales/{invoice_id}/status")).json()["status"] == "paid"
    assert len(await announced()) == 1


async def test_a_website_food_order_paid_online_closes_its_hospitality_bill(client, principal, as_principal, paystack, monkeypatch):
    """docs/PLAN-ONLINE-FOOD-ORDERS.md: the kernel sends Hospitality's order
    with its bill_ref; once Paystack confirms, the sale says bill.paid with
    that ref (Hospitality closes it and sends it to the kitchen) and never
    poses as an Inventory shop order."""
    from friday_common import Principal

    async def no_vat(org_id):
        return {"vat_registered": False}

    events = []

    async def capture(event_type, org_id, payload, **kw):
        events.append((event_type, payload))

    monkeypatch.setattr("app.main.get_etims_config", no_vat)
    monkeypatch.setattr("app.events.publish_event", capture)
    order_id = "21111111-2222-3333-4444-555555555555"
    body = {
        "order_id": order_id, "number": "A1B2C3D4", "total_cents": 14000, "currency": "KES", "email": "",
        "fallback_email": "owner@duka.test", "bill_ref": f"hospitality:order:{order_id}",
        "lines": [{"name": "Chapati + Egg", "quantity": 2, "unit_price_cents": 7000, "tax_code": "B"}],
    }
    as_principal(Principal(user_id="shop:k1", org_id=principal.org_id, role="shop", email="", via="shop"))
    assert (await client.post("/shop/checkout", json={**body, "bill_ref": "properties:lease:x"})).status_code == 422
    r = await client.post("/shop/checkout", json=body)
    assert r.status_code == 201, r.text

    reference = paystack["started"][-1][2]["reference"]
    paystack["verified"][reference] = {"status": "success", "amount": 14000, "currency": "KES", "channel": "mobile_money"}
    raw, headers = _signed({"event": "charge.success", "data": {"reference": reference}})
    assert (await client.post("/external/webhooks/paystack", content=raw, headers=headers)).status_code == 200
    sale = [p for t, p in events if t == "invoicing.pos_sale.recorded"]
    assert sale and "shop_order_id" not in sale[0] and sale[0]["bill_ref"] == body["bill_ref"]
    paid = [p for t, p in events if t == "invoicing.bill.paid"]
    assert paid == [{"bill_ref": body["bill_ref"], "invoice_number": "WEB-A1B2C3D4", "amount_cents": 14000, "location_id": None}]
