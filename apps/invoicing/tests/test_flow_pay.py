"""Pay with USDC at the till through Flow (flow_pay.py): a pending sale on
a Flow payment request, paid only when Flow says so. FlowProvider is faked;
never the real Flow API."""

import pytest
from fastapi import HTTPException

from app import flow_pay

PRICES = {"prices": [{"symbol": "USDC", "usd": 1.0, "kes": 129.5}], "usdKes": 129.5}


class FakeFlow:
    status = "pending"
    created: list = []
    cancelled: list = []

    def __init__(self, config):
        self.config = config

    async def get_prices(self, symbols="USDC"):
        return PRICES

    async def create_payment_request(self, network, currency, amount, reference, description="", expires_in_minutes=15):
        FakeFlow.created.append({"network": network, "currency": currency, "amount": amount, "reference": reference})
        self.reference = reference
        return {
            "id": "pr-1",
            "address": "0xShop",
            "amount": amount + "0417",
            "currency": currency,
            "network": network,
            "expiresAt": "2026-12-03T12:15:00Z",
            "reference": reference,
            "paymentUri": "ethereum:0xUSDC@8453/transfer?address=0xShop&uint256=1",
        }

    async def get_payment_request(self, request_id):
        last = FakeFlow.created[-1]
        return {"id": "pr-1", "status": FakeFlow.status, "reference": last["reference"], "address": "0xShop",
                "amount": last["amount"] + "0417", "currency": last["currency"], "network": last["network"],
                "expiresAt": "2026-12-04T12:00:00Z", "paymentUri": "ethereum:0xUSDC@8453/transfer?address=0xShop&uint256=1"}

    async def cancel_payment_request(self, request_id):
        FakeFlow.cancelled.append(request_id)
        return {"id": request_id, "status": "cancelled"}


@pytest.fixture
def flow(monkeypatch):
    async def config(org_id, provider):
        return {"api_key": "pk_live_x"} if provider == "flow" else {}

    FakeFlow.status, FakeFlow.created, FakeFlow.cancelled = "pending", [], []
    async def publish(*a, **kw):
        return None

    import app.pay_requests as pay_requests
    import app.webhooks as webhooks

    monkeypatch.setattr(flow_pay, "get_integration_config", config)
    monkeypatch.setattr(pay_requests, "get_integration_config", config)
    monkeypatch.setattr(webhooks, "get_integration_config", config)
    monkeypatch.setattr(pay_requests, "publish_event", publish)
    monkeypatch.setattr(flow_pay, "FlowProvider", FakeFlow)
    return FakeFlow


def _sale(cents=12_950):
    return {"lines": [{"description": "Bread", "quantity": 1, "unit_price_cents": cents}], "amount_cents": cents, "currency": "KES"}


def test_coin_amount_rounds_up_so_the_shop_is_never_short():
    assert flow_pay.coin_amount(12_950, "KES", PRICES, "USDC") == ("1.00", "129.5")  # KES 129.50
    assert flow_pay.coin_amount(12_951, "KES", PRICES, "USDC")[0] == "1.01"
    with pytest.raises(HTTPException):
        flow_pay.coin_amount(100, "EUR", PRICES, "USDC")


async def test_needs_flow_connected(client):
    assert (await client.post("/pos/sales/pay-with-flow", json=_sale())).status_code == 400


async def test_sale_waits_then_is_paid_when_flow_says_so(client, flow):
    resp = await client.post("/pos/sales/pay-with-flow", json={**_sale(), "network": "base"})
    assert resp.status_code == 201
    body = resp.json()
    assert body["amount"] == "1.000417" and body["currency"] == "USDC" and body["network"] == "base"
    assert body["qr_svg"].startswith("<svg") and body["rate"] == "129.5"
    assert flow.created[0]["reference"] == f"flow:{body['invoice_id']}"
    assert (await client.get(f"/pos/sales/{body['invoice_id']}/status")).json()["status"] == "pending"

    flow.status = "paid"
    # The poll is throttled per sale; Cancel asks Flow at once and keeps a paid sale.
    out = await client.post(f"/pos/sales/{body['invoice_id']}/cancel")
    assert out.json()["status"] == "paid"
    assert flow.cancelled == []


async def test_cancel_voids_and_cancels_the_request_at_flow(client, flow):
    body = (await client.post("/pos/sales/pay-with-flow", json=_sale())).json()
    out = await client.post(f"/pos/sales/{body['invoice_id']}/cancel")
    assert out.json()["status"] == "void"
    assert flow.cancelled == ["pr-1"]


async def _sent_invoice(client, currency="KES"):
    inv = (await client.post("/invoices", json={"currency": currency, "lines": [{"description": "Consulting", "quantity": 1, "unit_price_cents": 5000}]})).json()
    return (await client.patch(f"/invoices/{inv['id']}/status", json={"status": "sent"})).json()


async def test_invoice_usdc_link_then_the_public_page_sees_it_paid(client, flow, principal):
    import app.webhooks as webhooks

    webhooks._last_flow_view.clear()
    inv = await _sent_invoice(client)
    r = await client.post(f"/invoices/{inv['id']}/flow-link")
    assert r.status_code == 201, r.text
    # KES 50.00 at 129.5 KES per USDC is 0.386..., rounded up to 0.39.
    assert flow.created[-1]["amount"] == "0.39" and flow.created[-1]["currency"] == "USDC"

    view = (await client.get("/external/webhooks/flow-pay", params={"o": principal.org_id, "i": inv["id"]})).json()
    assert view["status"] == "pending" and view["amount"] == "0.390417" and view["qr_svg"].startswith("<svg")
    assert view["number"] == inv["number"] and "rate" not in view

    flow.status = "paid"
    webhooks._last_flow_view.clear()
    view = (await client.get("/external/webhooks/flow-pay", params={"o": principal.org_id, "i": inv["id"]})).json()
    assert view["status"] == "paid"
    out = (await client.get(f"/invoices/{inv['id']}")).json()
    assert out["status"] == "paid" and [p["method"] for p in out["payments"]] == ["flow"]


async def test_usdc_links_are_for_kes_and_usd_invoices(client, flow):
    inv = await _sent_invoice(client, currency="EUR")
    assert (await client.post(f"/invoices/{inv['id']}/flow-link")).status_code == 400


async def test_the_public_page_answers_nothing_for_an_invoice_without_a_usdc_link(client, flow, principal):
    inv = await _sent_invoice(client)
    r = await client.get("/external/webhooks/flow-pay", params={"o": principal.org_id, "i": inv["id"]})
    assert r.status_code == 404
