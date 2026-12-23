"""The DigiTax client and the sender's rules: request shapes, errors,
the 409 lookup, webhook signatures, backoff and status transitions. No
database and no DigiTax needed."""

import base64
import hashlib
import hmac
import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx
import pytest

from friday_common.etims import DigitaxClient, DigitaxError, SaleDocument, SaleLine
from friday_common.etims.digitax import credit_note_body, offline_receipt_url, sale_body, verify_webhook


def doc(number="POS-20261128-AB12CD", **kw) -> SaleDocument:
    return SaleDocument(
        number=number,
        trader_no=0,
        # 22:30 UTC is already the 29th in Nairobi.
        issued_at=datetime(2026, 11, 28, 22, 30, tzinfo=UTC),
        lines=[
            SaleLine(name="Cooking oil 1L", quantity=Decimal(2), unit_price_cents=58000, total_cents=116000, vat_cents=16000, tax_code="B", barcode="prod-1", item_class="50151500"),
            SaleLine(name="Delivery", quantity=Decimal(1), unit_price_cents=5000, total_cents=5000, vat_cents=0, tax_code="A"),
        ],
        payment_method="mpesa",
        **kw,
    )


def test_sale_body_sends_items_inline_with_the_friday_product_as_barcode():
    body = sale_body(doc(buyer_pin="P051234567X", buyer_name="Duka Ltd"), "https://shop.example/kernel/external/webhooks/digitax/o1")
    assert body["trader_invoice_number"] == "POS-20261128-AB12CD"
    assert body["sale_date"] == "2026-11-29"  # the day in Kenya
    assert body["payment_type_code"] == "06" and body["invoice_status_code"] == "02"
    assert body["customer_tin"] == "P051234567X" and body["customer_name"] == "Duka Ltd"
    assert body["callback_url"].endswith("/digitax/o1")
    oil, delivery = body["items"]
    assert oil["item_bar_code"] == "prod-1" and oil["id"] == "prod-1" and not oil["is_stockable"]
    assert oil["item_class_code"] == "50151500" and oil["item_tax_type_code"] == "B"
    assert (oil["quantity"], oil["unit_price"], oil["total_amount"]) == (2.0, 580.0, 1160.0)
    assert (oil["taxable_amount"], oil["tax_amount"]) == (1000.0, 160.0)
    # A line without a product: a stable made-up barcode, a service class.
    assert delivery["item_bar_code"].startswith("friday-") and not delivery["is_stockable"]
    assert delivery["item_class_code"] == "99020000"
    assert sale_body(doc())["items"][1]["item_bar_code"] == delivery["item_bar_code"]
    assert "customer_tin" not in sale_body(doc()) and "callback_url" not in sale_body(doc())


def test_totals_are_quantity_times_unit_price_to_the_cent():
    # KES 29.99 for 2 (INV-202611-F7E042 on the shared box): 14.995 a unit.
    odd = SaleDocument(
        number="INV-1", trader_no=0, issued_at=datetime(2026, 11, 25, 18, 10, tzinfo=UTC), payment_method="cash",
        lines=[SaleLine(name="Diffuser", quantity=Decimal(2), unit_price_cents=1500, total_cents=2999, vat_cents=414, tax_code="B", barcode="p")],
    )
    (item,) = sale_body(odd)["items"]
    assert (item["unit_price"], item["total_amount"]) == (15.0, 30.0)
    assert round(item["quantity"] * item["unit_price"], 2) == item["total_amount"]
    assert item["discount_amount"] == 0.01  # the rounding cent
    assert (item["taxable_amount"], item["tax_amount"]) == (25.85, 4.14)  # Friday's figures, unchanged


def test_future_date_waits_and_other_refusals_fail():
    assert DigitaxError(400, "sale_date sale date cannot be in the future").transient
    assert not DigitaxError(400, "not enough stock for item").transient
    assert not DigitaxError(400, "total amount must be equal to quantity times unit price").transient


def test_credit_note_body_names_digitax_s_sale():
    body = credit_note_body(doc(number="RET-20261128-ZZ"), "sale_01ABC")
    assert body["sale_id"] == "sale_01ABC" and body["trader_invoice_number"] == "RET-20261128-ZZ"
    assert body["credit_note_reason"] == "06" and body["return_date"] == "2026-11-29"
    assert body["items"][0] == {
        "item_bar_code": "prod-1",
        "quantity": 2.0,
        "unit_price": 580.0,
        "total_amount": 1160.0,
        "discount_amount": 0.0,
        "taxable_amount": 1000.0,
        "tax_amount": 160.0,
    }


def test_offline_receipt_url():
    assert offline_receipt_url("business_01", "POS-1") == "https://receipt.dg.tax/r/business_01/POS-1"
    assert offline_receipt_url("", "POS-1") == ""


async def test_client_requests_and_errors():
    seen = []

    def digitax(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, request.headers.get("x-api-key")))
        if request.url.path.endswith("/sales-with-items"):
            body = json.loads(request.content)
            if not body["items"]:
                return httpx.Response(400, json={"message": "items required", "code": "bad_request"})
            return httpx.Response(201, json={"id": "sale_1", "status": "PENDING"})
        if request.url.path.endswith("/sales/sale_1"):
            return httpx.Response(200, json={"id": "sale_1", "status": "COMPLETED"})
        return httpx.Response(503, json={"message": "down", "code": "unavailable"})

    c = DigitaxClient("dk_test", transport=httpx.MockTransport(digitax))
    assert (await c.create_sale(sale_body(doc())))["id"] == "sale_1"
    assert (await c.get_sale("sale_1"))["status"] == "COMPLETED"
    assert seen[0] == ("POST", "/ke/v2/sales-with-items", "dk_test") and seen[1] == ("GET", "/ke/v2/sales/sale_1", "dk_test")
    with pytest.raises(DigitaxError) as bad:
        await c.create_sale({"items": []})
    assert bad.value.status == 400 and bad.value.message == "items required" and not bad.value.transient
    with pytest.raises(DigitaxError) as down:
        await c.create_credit_note({})
    assert down.value.status == 503 and down.value.transient

    def unreachable(request):
        raise httpx.ConnectTimeout("timed out")

    with pytest.raises(DigitaxError) as gone:
        await DigitaxClient("k", transport=httpx.MockTransport(unreachable)).etims_info()
    assert gone.value.status == 0 and gone.value.transient and "k" not in str(gone.value).split(":")[-1]


async def test_find_sale_pages_through_get_sales():
    asked = []

    def digitax(request: httpx.Request) -> httpx.Response:
        asked.append(dict(request.url.params))
        if "after" not in request.url.params:
            return httpx.Response(200, json={"data": [{"id": "sale_a", "trader_invoice_number": "POS-X"}], "pagination": {"next": "sale_a"}})
        return httpx.Response(200, json={"data": [{"id": "sale_b", "trader_invoice_number": "POS-Y"}], "pagination": {"next": None}})

    c = DigitaxClient("k", transport=httpx.MockTransport(digitax))
    found = await c.find_sale("POS-Y", date(2026, 11, 28), date(2026, 11, 29))
    assert found["id"] == "sale_b"
    assert asked[0]["start_date"] == "2026-11-28" and asked[0]["end_date"] == "2026-11-29" and asked[1]["after"] == "sale_a"
    assert await c.find_sale("POS-Z", date(2026, 11, 28), date(2026, 11, 28)) is None


def sign(secret: str, msg_id: str, stamp: str, body: bytes) -> str:
    key = base64.b64decode(secret.removeprefix("whsec_"))
    return "v1," + base64.b64encode(hmac.new(key, f"{msg_id}.{stamp}.".encode() + body, hashlib.sha256).digest()).decode()


def test_webhook_signature():
    secret = "whsec_" + base64.b64encode(b"a-test-secret-of-some-length").decode()
    body = b'{"event":"sale.sync","data":{"digitax_id":"sale_1"}}'
    now = 1763200000
    headers = {"webhook-id": "msg_1", "webhook-timestamp": str(now), "webhook-signature": "v1,bm9wZQ== " + sign(secret, "msg_1", str(now), body)}
    assert verify_webhook(secret, headers, body, now=now)
    assert not verify_webhook(secret, headers, body + b" ", now=now)  # body changed
    assert not verify_webhook("whsec_" + base64.b64encode(b"another").decode(), headers, body, now=now)
    assert not verify_webhook(secret, headers, body, now=now + 301)  # too old
    assert not verify_webhook(secret, {**headers, "webhook-id": ""}, body, now=now)
    assert not verify_webhook("", headers, body, now=now)


def test_backoff_and_status_transitions():
    from app.etims_digitax import apply_sale, backoff
    from app.models import Invoice

    assert [backoff(n).total_seconds() for n in range(1, 7)] == [60, 300, 1800, 7200, 21600, 21600]

    now = datetime(2026, 11, 28, 12, 0, tzinfo=UTC)
    inv = Invoice(number="POS-1", etims_attempts=1, etims_provider_ref="", etims_status="pending")
    assert apply_sale(inv, {"id": "sale_1", "status": "PENDING"}, now) == "sent"
    assert inv.etims_status == "pending" and inv.etims_provider_ref == "sale_1" and inv.etims_via == "digitax"
    assert inv.etims_next_attempt_at == now + timedelta(minutes=10)  # then asked, if no callback came

    assert apply_sale(inv, {"id": "sale_1", "status": "FAILED", "kra_response_message": "Invalid PIN"}, now) == "failed"
    assert inv.etims_status == "failed" and inv.etims_error == "Invalid PIN" and inv.etims_next_attempt_at is None

    done = {
        "id": "sale_1",
        "status": "COMPLETED",
        "serial_number": "KRACU0100000001",
        "invoice_number": 123,
        "receipt_signature": "SIGN",
        "internal_data": "INTRL",
        "date": "28/11/2026",
        "time": "12:00:01",
        "etims_url": "https://etims.kra.go.ke/common/link/etims/receipt/indexEtimsReceiptData?Data=X",
    }
    assert apply_sale(inv, done, now) == "filed"
    assert inv.etims_status == "submitted" and inv.etims_invoice_no == "KRACU0100000001/123" and inv.etims_error == ""
    assert inv.etims_url.endswith("Data=X") and inv.etims_sdc_time == "28/11/2026 12:00:01" and inv.etims_filed_by == "DigiTax (automatic)"
