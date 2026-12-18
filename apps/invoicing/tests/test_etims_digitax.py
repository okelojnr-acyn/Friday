"""eTIMS through DigiTax, against a fake DigiTax: pending until KRA
answers, an idempotent resend after a lost answer, credit notes after
their sale, the signed callback (confirmed with GET /sales/{id}), refusals
and Retry, and the receipt's QR from the first print."""

import base64
import hashlib
import hmac
import json
import time
import uuid
from dataclasses import replace

import httpx
import pytest

from app import etims_digitax, etims_routes
from app import main as invoicing_main

SECRET = "whsec_" + base64.b64encode(b"digitax-test-secret").decode()
CFG = {
    "enabled": True,
    "mode": "digitax",
    "digitax_api_key": "dk_test",
    "digitax_webhook_secret": SECRET,
    "digitax_business_id": "business_01",
    "public_url": "https://shop.example/kernel",
    "tax_pin": "P051234567X",
    "business_name": "Duka",
    "default_code": "B",
    "rates": [{"code": "A", "name": "Exempt", "rate_bp": 0}, {"code": "B", "name": "VAT", "rate_bp": 1600}],
}


class FakeDigitax:
    """Sales by number; `lose_next` drops the answer to the next POST
    after DigiTax has taken it (a timeout on Friday's side)."""

    def __init__(self):
        self.sales: dict[str, dict] = {}
        self.posts: list[tuple[str, dict]] = []
        self.lose_next = False
        self.refuse = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["x-api-key"] == "dk_test"
        path = request.url.path.removeprefix("/ke/v2")
        if request.method == "POST":
            body = json.loads(request.content)
            self.posts.append((path, body))
            if self.refuse:
                return httpx.Response(400, json={"message": "item_class_code is invalid", "code": "bad_request"})
            number = body["trader_invoice_number"]
            if number in self.sales and self.sales[number]["status"] != "FAILED":
                return httpx.Response(409, json={"message": "duplicate trader_invoice_number", "code": "conflict"})
            sale = {"id": f"sale_{len(self.sales) + 1}", "trader_invoice_number": number, "status": "PENDING", "original_sale_id": body.get("sale_id")}
            self.sales[number] = sale
            if self.lose_next:
                self.lose_next = False
                raise httpx.ReadTimeout("lost")
            return httpx.Response(201, json=sale)
        if path == "/sales":
            return httpx.Response(200, json={"data": list(self.sales.values()), "pagination": {"next": None}})
        for sale in self.sales.values():
            if path == f"/sales/{sale['id']}":
                return httpx.Response(200, json=sale)
        return httpx.Response(404, json={"message": "not found", "code": "not_found"})

    def complete(self, number: str) -> dict:
        sale = self.sales[number]
        sale.update(status="COMPLETED", serial_number="KRACU01", invoice_number=len(self.sales), receipt_signature="SIGN", internal_data="INTRL", date="28/11/2026", time="12:00:00", etims_url=f"https://etims.kra.go.ke/check?{number}")
        return sale


@pytest.fixture
def digitax(monkeypatch):
    monkeypatch.setenv("ETIMS_AUTOMATION", "1")
    fake = FakeDigitax()

    async def cfg(org_id):
        return CFG

    for mod in (etims_routes, etims_digitax, invoicing_main):
        monkeypatch.setattr(mod, "get_etims_config", cfg)
    real = etims_routes.DigitaxClient
    make = lambda key: real(key, transport=httpx.MockTransport(fake.handler))  # noqa: E731
    monkeypatch.setattr(etims_routes, "DigitaxClient", make)
    monkeypatch.setattr(etims_digitax, "DigitaxClient", make)
    return fake


@pytest.fixture
def admin(as_principal, principal):
    as_principal(replace(principal, role="admin"))


def sale(**kw):
    return {
        "client_sale_id": str(uuid.uuid4()),
        "currency": "KES",
        "method": "mpesa",
        "amount_cents": 121000,
        "prices_include_tax": True,
        "lines": [
            {"description": "Cooking oil 1L", "quantity": 2, "unit_price_cents": 58000, "product_id": str(uuid.uuid4()), "tax_code": "B", "vat_cents": 16000},
            {"description": "Maize flour 2kg", "quantity": 1, "unit_price_cents": 5000, "tax_code": "A", "vat_cents": 0},
        ],
        **kw,
    }


async def rows(client, status="any"):
    return {r["number"]: r for r in (await client.get("/etims/invoices", params={"scope": "all", "status": status})).json()}


async def test_a_till_sale_is_pending_until_kra_answers_and_its_qr_works_at_once(client, admin, digitax):
    made = (await client.post("/pos/sales", json=sale())).json()
    # The till's receipt carries DigiTax's offline check link before anything is sent.
    assert made["etims_receipt"]["check_url"] == f"https://receipt.dg.tax/r/business_01/{made['number']}"
    assert made["etims_receipt"]["qr_svg"].startswith("<svg") and made["etims_receipt"]["invoice_no"] == ""

    assert (await client.post("/etims/send")).json() == {"sent": 1, "filed": 0, "failed": 0, "waiting": 0}
    path, body = digitax.posts[0]
    assert path == "/sales-with-items" and body["trader_invoice_number"] == made["number"]
    assert body["callback_url"].endswith(f"/external/webhooks/digitax/{made['org_id']}")
    assert body["items"][0]["item_bar_code"] == made["lines"][0]["product_id"]
    row = (await rows(client))[made["number"]]
    assert row["status"] == "pending" and row["via"] == "digitax"  # queued is not filed
    assert made["number"] in await rows(client, "pending")
    # Nothing more to send now; the poll comes later.
    assert (await client.post("/etims/send")).json()["sent"] == 0 and len(digitax.posts) == 1
    # Hand-filing can't race DigiTax.
    assert (await client.post(f"/etims/invoices/{made['id']}/filed", json={"etims_invoice_no": "x"})).status_code == 409

    digitax.complete(made["number"])
    asked = (await client.post(f"/etims/invoices/{made['id']}/retry")).json()  # "ask now"
    assert asked["status"] == "submitted" and asked["etims_invoice_no"] == "KRACU01/1"
    assert asked["receipt_check_url"] == f"https://etims.kra.go.ke/check?{made['number']}"
    e = (await client.get(f"/etims/receipt/{made['number']}")).json()["etims"]
    assert e["check_url"].startswith("https://etims.kra.go.ke/") and e["receipt_sign"] == "SIGN"


async def test_a_lost_answer_is_resent_with_the_same_number_and_matched_not_doubled(client, admin, digitax):
    made = (await client.post("/pos/sales", json=sale())).json()
    digitax.lose_next = True
    assert (await client.post("/etims/send")).json()["waiting"] == 1
    row = (await rows(client))[made["number"]]
    assert row["status"] == "pending" and "reach" in row["error"]
    # Retry now: DigiTax says 409, Friday finds the sale it already has.
    again = (await client.post(f"/etims/invoices/{made['id']}/retry")).json()
    assert again["status"] == "pending" and again["error"] == ""
    assert [b["trader_invoice_number"] for _, b in digitax.posts] == [made["number"], made["number"]]
    assert len(digitax.sales) == 1
    digitax.complete(made["number"])
    assert (await client.post(f"/etims/invoices/{made['id']}/retry")).json()["status"] == "submitted"


async def test_a_credit_note_goes_after_its_sale_with_digitax_s_sale_id(client, a_till, admin, digitax):
    shift = (await client.post("/pos/shifts/open", json={"opening_float_cents": 0})).json()
    made = (await client.post("/pos/sales", json=sale(shift_id=shift["id"]))).json()
    ret = (await client.post(f"/pos/sales/{made['number']}/return?shift_id={shift['id']}")).json()
    await client.post("/etims/send")
    assert [p for p, _ in digitax.posts] == ["/sales-with-items"]  # the return waits
    digitax.complete(made["number"])
    await client.post(f"/etims/invoices/{made['id']}/retry")
    sent = (await client.post(f"/etims/invoices/{ret['id']}/retry")).json()
    assert sent["status"] == "pending"
    path, body = digitax.posts[-1]
    assert path == "/credit-notes-with-barcode" and body["sale_id"] == digitax.sales[made["number"]]["id"]
    assert body["trader_invoice_number"] == ret["number"] and body["items"][0]["item_bar_code"] == made["lines"][0]["product_id"]


def signed(body: bytes, secret: str = SECRET) -> dict:
    """Standard Webhooks headers, as DigiTax sends them."""
    msg_id, stamp = f"msg_{uuid.uuid4().hex}", str(int(time.time()))
    key = base64.b64decode(secret.removeprefix("whsec_"))
    sig = base64.b64encode(hmac.new(key, f"{msg_id}.{stamp}.".encode() + body, hashlib.sha256).digest()).decode()
    return {"webhook-id": msg_id, "webhook-timestamp": stamp, "webhook-signature": f"v1,{sig}", "content-type": "application/json"}


async def test_the_callback_is_checked_then_confirmed_with_digitax(client, admin, digitax):
    made = (await client.post("/pos/sales", json=sale())).json()
    await client.post("/etims/send")
    sale_id = digitax.sales[made["number"]]["id"]
    digitax.complete(made["number"])
    # The body claims success, but only DigiTax's own answer counts; a bad signature is refused.
    body = json.dumps({"event": "sale.sync", "data": {"digitax_id": sale_id, "trader_invoice_number": made["number"], "queue_status": "COMPLETED"}}).encode()
    url = f"/external/webhooks/digitax/{made['org_id']}"
    headers = signed(body)
    bad = {**headers, "webhook-signature": "v1," + base64.b64encode(b"x" * 32).decode()}
    assert (await client.post(url, content=body, headers=bad)).status_code == 401
    assert (await rows(client))[made["number"]]["status"] == "pending"
    assert (await client.post(url, content=body, headers=headers)).status_code == 200
    assert (await rows(client))[made["number"]]["status"] == "submitted"
    # The same delivery again, or an event for a sale Friday doesn't have: 200, nothing changes.
    assert (await client.post(url, content=body, headers=headers)).status_code == 200


async def test_a_refusal_is_failed_with_the_reason_and_retried_with_the_same_number(client, admin, digitax):
    made = (await client.post("/pos/sales", json=sale())).json()
    digitax.refuse = True
    assert (await client.post("/etims/send")).json()["failed"] == 1
    row = (await rows(client, "failed"))[made["number"]]
    assert row["error"] == "item_class_code is invalid"
    assert made["number"] not in await rows(client, "pending")
    # KRA refused it later instead (callback/poll): the reason is kept too.
    digitax.refuse = False
    again = (await client.post(f"/etims/invoices/{made['id']}/retry")).json()
    assert again["status"] == "pending"
    digitax.sales[made["number"]].update(status="FAILED", kra_response_message="Invalid customer PIN")
    failed = (await client.post(f"/etims/invoices/{made['id']}/retry")).json()
    assert failed["status"] == "failed" and failed["error"] == "Invalid customer PIN"
    # Fixed and sent again: DigiTax allows a failed number to be reused.
    assert (await client.post(f"/etims/invoices/{made['id']}/retry")).json()["status"] == "pending"
    assert [b["trader_invoice_number"] for _, b in digitax.posts].count(made["number"]) == 3


async def test_a_sample_sale_is_never_filed(client, admin, digitax):
    """Trial sample data (kernel sampledata marks it 'sample'): no sweep,
    retry or hand-filing reaches KRA with it."""
    from sqlalchemy import text

    from friday_common.db import make_engine
    from friday_common.settings import get_settings

    made = (await client.post("/pos/sales", json=sale(method="cash"))).json()
    async with make_engine().begin() as conn:
        await conn.execute(text("SELECT set_config('app.current_org_id', :o, true)"), {"o": made["org_id"]})
        await conn.execute(text(f'UPDATE "{get_settings().db_schema}".invoices SET etims_status = \'sample\' WHERE id = :id'), {"id": made["id"]})
    assert (await client.post("/etims/send")).json()["sent"] == 0 and digitax.posts == []
    assert made["number"] not in await rows(client)
    for path, body in [("retry", None), ("filed", {"etims_invoice_no": "x"}), ("unfile", None)]:
        assert (await client.post(f"/etims/invoices/{made['id']}/{path}", json=body)).status_code == 409, path
    assert digitax.posts == []


async def test_two_sends_at_once_file_a_sale_with_kra_once(client, admin, monkeypatch):
    """Direct to KRA (OSCU): a double click on Send, or two admins, must not
    file the sale twice, nor mark a filed sale failed because KRA refused
    the second copy (which invites filing it again in the portal)."""
    import asyncio

    from friday_common.etims import EtimsError

    monkeypatch.setenv("ETIMS_AUTOMATION", "1")
    cfg = {**CFG, "mode": "oscu", "cmc_key": "cmc"}

    async def get_cfg(org_id):
        return cfg

    for mod in (etims_routes, invoicing_main):
        monkeypatch.setattr(mod, "get_etims_config", get_cfg)
    filed: list[int] = []

    class FakeKra:
        async def save_sale(self, body):
            await asyncio.sleep(0.3)  # both sends are in flight at once
            if body["invcNo"] in filed:
                raise EtimsError("924", "invoice number already exists")
            filed.append(body["invcNo"])
            return {"curRcptNo": 7, "totRcptNo": 7, "rcptSign": "SIGN", "intrlData": "I", "sdcDateTime": "20261218120000"}

    monkeypatch.setattr(etims_routes, "EtimsConfig", type("C", (), {"from_kernel": staticmethod(lambda c: c)}))
    monkeypatch.setattr(etims_routes, "OscuClient", lambda conf: FakeKra())

    made = (await client.post("/pos/sales", json=sale(method="cash"))).json()
    a, b = await asyncio.gather(client.post("/etims/send"), client.post("/etims/send"))
    assert a.status_code == b.status_code == 200, (a.text, b.text)
    assert len(filed) == 1
    assert a.json()["sent"] + b.json()["sent"] == 1 and a.json()["failed"] + b.json()["failed"] == 0
    row = (await rows(client))[made["number"]]
    assert row["status"] == "submitted"
    # A later send finds nothing to do.
    assert (await client.post("/etims/send")).json() == {"sent": 0, "failed": 0} and len(filed) == 1
