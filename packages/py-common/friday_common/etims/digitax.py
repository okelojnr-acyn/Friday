"""A client for DigiTax (https://ke.docs.digitax.tech), a KRA-approved
eTIMS integrator: the business's sales go to DigiTax, which runs the
control unit and files them with KRA. Next to the OSCU client, not
instead of it: OSCU stays the way out.

- One API key per business (`X-API-Key`); the key decides the business.
- Every sale starts PENDING in DigiTax's queue and ends COMPLETED or
  FAILED. Friday marks a sale filed only once it is COMPLETED.
- `trader_invoice_number` is Friday's own document number: unique per
  business, so a resend is recognised (409) instead of filed twice.
- Callbacks (`sale.sync`) are signed per Standard Webhooks; Friday
  verifies the signature and then asks GET /sales/{id} itself.

Nothing here runs unless a server sets ETIMS_AUTOMATION=1.
"""

import base64
import hashlib
import hmac
import time
from datetime import date
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal
from typing import Any

import httpx

from .codes import CREDIT_NOTE_REFUND, PAYMENT_METHODS, PAYMENT_OTHER, SALES_STATUS_APPROVED
from .payload import CODES, NAIROBI, SaleDocument, line_amounts, money

BASE_URL = "https://api.digitax.tech/ke/v2"
# A receipt's QR before (and after) DigiTax answers: shows the status,
# then KRA's own check page once the sale is COMPLETED.
OFFLINE_RECEIPT = "https://receipt.dg.tax/r/{business_id}/{number}"
# Item class fallbacks from DigiTax's guide: goods, services.
CLASS_GOODS = "99010000"
CLASS_SERVICE = "99020000"


class DigitaxError(Exception):
    """DigiTax refused the request or could not be reached. `status` is
    the HTTP status (0 when unreachable)."""

    def __init__(self, status: int, message: str):
        super().__init__(f"DigiTax {status or 'unreachable'}: {message}")
        self.status = status
        self.message = message

    @property
    def transient(self) -> bool:
        """Worth retrying as it is: DigiTax down, or a key problem the
        business fixes in settings (the sale itself is fine)."""
        if self.status == 0 or self.status >= 500 or self.status in (401, 403, 429):
            return True
        # DigiTax checks sale_date against its own (UTC) day, so from 00:00 to
        # 03:00 in Kenya the sale's true date is "in the future": wait it out.
        return "cannot be in the future" in self.message


def offline_receipt_url(business_id: str, number: str) -> str:
    return OFFLINE_RECEIPT.format(business_id=business_id, number=number) if business_id else ""


def _day(doc: SaleDocument) -> str:
    # Never a future date to DigiTax: the sale's day in Kenya.
    return doc.issued_at.astimezone(NAIROBI).date().isoformat()


def _items(doc: SaleDocument) -> list[dict]:
    out = []
    for line in doc.lines:
        a = line_amounts(line, doc.prices_include_tax)
        # DigiTax wants total_amount == quantity x unit_price to the cent. Round
        # the unit price UP to a cent; the extra cent(s) go to the discount, so
        # taxable and tax amounts stay exactly Friday's.
        # shortcut: a fractional quantity (0.333 kg) can still miss by a cent; fix when a shop sells by weight through DigiTax.
        unit = a["price"].quantize(Decimal(1), rounding=ROUND_CEILING)
        total = (unit * a["qty"]).quantize(Decimal(1), rounding=ROUND_HALF_UP)
        # The barcode is the Friday product id; a typed invoice line has
        # none, so its name stands in (the same name is the same item).
        bar = line.barcode or "friday-" + hashlib.sha1(line.name.encode()).hexdigest()[:16]
        out.append(
            {
                "item_bar_code": bar,
                "item_name": line.name[:200],
                "item_class_code": line.item_class or (CLASS_GOODS if line.barcode else CLASS_SERVICE),
                "item_tax_type_code": line.tax_code if line.tax_code in CODES else "B",
                # Friday keeps the stock. Stockable items need stock sent to DigiTax
                # first, or every sale fails "not enough stock for item" (asked
                # DigiTax in writing 2026-12-23; revisit with their answer).
                "is_stockable": False,
                "quantity": float(a["qty"]),
                "unit_price": money(unit),
                "total_amount": money(total),
                "discount_amount": money(total - a["gross"]),
                "taxable_amount": money(a["gross"] - a["vat"]),
                "tax_amount": money(a["vat"]),
            }
        )
    return out


def sale_body(doc: SaleDocument, callback_url: str = "") -> dict:
    """POST /sales-with-items: items described inline, so products need no
    separate registration with DigiTax."""
    items = []
    for item in _items(doc):
        # shortcut: DigiTax lists items[].id as required without saying what it is; the barcode is sent. Confirm on the sandbox.
        items.append({"id": item["item_bar_code"], **item})
    body: dict[str, Any] = {
        "sale_date": _day(doc),
        "trader_invoice_number": doc.number[:50],
        "payment_type_code": PAYMENT_METHODS.get(doc.payment_method, PAYMENT_OTHER),
        "invoice_status_code": SALES_STATUS_APPROVED,
        "items": items,
    }
    if doc.buyer_pin:
        body["customer_tin"] = doc.buyer_pin
        body["customer_name"] = doc.buyer_name[:60] or doc.buyer_pin
    if callback_url:
        body["callback_url"] = callback_url
    return body


def credit_note_body(doc: SaleDocument, sale_id: str, callback_url: str = "") -> dict:
    """POST /credit-notes-with-barcode: a refund against DigiTax's id of
    the original sale, items by the same barcodes the sale used."""
    items = [{k: v for k, v in item.items() if k not in ("item_name", "item_class_code", "item_tax_type_code", "is_stockable")} for item in _items(doc)]
    body: dict[str, Any] = {
        "sale_id": sale_id,
        "return_date": _day(doc),
        "trader_invoice_number": doc.number[:50],
        "credit_note_reason": CREDIT_NOTE_REFUND,
        "items": items,
    }
    if callback_url:
        body["callback_url"] = callback_url
    return body


class DigitaxClient:
    def __init__(self, api_key: str, transport: httpx.AsyncBaseTransport | None = None, timeout: float = 20.0, base_url: str = BASE_URL):
        self._key = api_key
        self._transport = transport
        self._timeout = timeout
        self._base = base_url.rstrip("/")

    async def _call(self, method: str, path: str, *, json: dict | None = None, params: dict | None = None) -> Any:
        headers = {"X-API-Key": self._key, "Accept": "application/json"}
        try:
            async with httpx.AsyncClient(transport=self._transport, timeout=self._timeout) as http:
                resp = await http.request(method, f"{self._base}{path}", json=json, params=params, headers=headers)
        except httpx.HTTPError as exc:
            raise DigitaxError(0, f"could not reach DigiTax: {type(exc).__name__}") from exc
        try:
            out = resp.json()
        except ValueError:
            out = {}
        if resp.status_code >= 400:
            raise DigitaxError(resp.status_code, str((out or {}).get("message") or resp.reason_phrase))
        return out

    async def etims_info(self) -> dict:
        """GET /etims-info: the business and branch this key belongs to."""
        return await self._call("GET", "/etims-info")

    async def create_sale(self, body: dict) -> dict:
        return await self._call("POST", "/sales-with-items", json=body)

    async def create_credit_note(self, body: dict) -> dict:
        return await self._call("POST", "/credit-notes-with-barcode", json=body)

    async def get_sale(self, sale_id: str) -> dict:
        return await self._call("GET", f"/sales/{sale_id}")

    async def find_sale(self, number: str, start: date, end: date, max_pages: int = 50) -> dict | None:
        """A sale by Friday's number. DigiTax can't look one up by it, so
        this scans GET /sales by creation date (after a 409 on a resend
        whose first answer was lost)."""
        params: dict[str, Any] = {"start_date": start.isoformat(), "end_date": end.isoformat(), "page_size": 20}
        for _ in range(max_pages):
            page = await self._call("GET", "/sales", params=params)
            for sale in page.get("data") or []:
                if sale.get("trader_invoice_number") == number:
                    return sale
            nxt = (page.get("pagination") or {}).get("next")
            if not nxt:
                return None
            params["after"] = nxt
        return None


def verify_webhook(secret: str, headers: dict, body: bytes, now: float | None = None, tolerance: int = 300) -> bool:
    """Standard Webhooks: HMAC-SHA256 over "{id}.{timestamp}.{raw body}"
    with the base64-decoded part of whsec_..., compared with each "v1,"
    signature in webhook-signature; the timestamp within 5 minutes."""
    msg_id = headers.get("webhook-id") or ""
    stamp = headers.get("webhook-timestamp") or ""
    sigs = headers.get("webhook-signature") or ""
    if not (secret.startswith("whsec_") and msg_id and stamp.isdigit() and sigs):
        return False
    if abs((now if now is not None else time.time()) - int(stamp)) > tolerance:
        return False
    try:
        key = base64.b64decode(secret[len("whsec_"):])
    except ValueError:
        return False
    want = base64.b64encode(hmac.new(key, f"{msg_id}.{stamp}.".encode() + body, hashlib.sha256).digest()).decode()
    for part in sigs.split():
        version, _, sig = part.partition(",")
        if version == "v1" and hmac.compare_digest(sig, want):
            return True
    return False
