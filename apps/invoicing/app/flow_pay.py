"""Pay with USDC at the till, through the business's own Flow wallet.

The same rule as Paystack and Pesapal: a sale counts as paid only when
Flow itself says its payment request is paid (Flow sees the exact tagged
amount arrive in the business's wallet on chain). Until then the sale
waits as "pending"; the till's status poll asks Flow (`settle_flow_sale`).

The sale stays in the business's currency (KES on the receipt, for VAT
and eTIMS); the coin amount and the rate used are kept on the invoice
(flow_amount, flow_rate) for the payment line and the books.
"""

from __future__ import annotations

import logging
import math
import uuid
from datetime import UTC, datetime

import segno
from fastapi import HTTPException
from friday_common import get_integration_config
from friday_common.integrations import FlowError, FlowProvider
from sqlalchemy.ext.asyncio import AsyncSession

from .events import invoice_lines_payload, publish_invoice_paid, publish_pos_sale_recorded
from .models import Invoice, Payment

log = logging.getLogger(__name__)

# What a shop can be paid in, and the networks a till offers first (Flow's order).
COINS = ("USDC", "USDT")
DEFAULT_NETWORK = "base"
# Long enough to open a wallet and pay; short enough that the rate holds.
REQUEST_MINUTES = 15


async def flow_provider(org_id: str) -> FlowProvider:
    config = await get_integration_config(org_id, "flow")
    if not config.get("api_key"):
        raise HTTPException(400, "Flow is not connected: add its key in Apps & integrations > Flow")
    return FlowProvider(config)


def coin_amount(charged_cents: int, currency: str, prices: dict, coin: str) -> tuple[str, str]:
    """The sale's total in `coin` (rounded UP to the cent, so the shop is
    never short) and the local-currency-per-coin rate used, from Flow's
    /prices (USD direct; KES derived from CoinGecko's exchange rates)."""
    row = next((p for p in prices.get("prices", []) if p.get("symbol") == coin), None)
    key = {"KES": "kes", "USD": "usd"}.get(currency.upper())
    rate = row.get(key) if row and key else None
    if not rate:
        raise HTTPException(400, f"Flow has no {coin} rate in {currency} right now; take another payment method")
    coins = math.ceil(charged_cents / rate) / 100  # (cents / rate) is coin-cents
    return f"{coins:.2f}", f"{rate:.4f}".rstrip("0").rstrip(".")


async def open_request(invoice: Invoice, charged_cents: int, org_id: str, coin: str, network: str) -> dict:
    """Opens the Flow payment request for a pending till sale and stores it
    on the invoice. Returns what the till shows: the QR, address, amount."""
    if coin not in COINS:
        raise HTTPException(422, f"pay with one of {', '.join(COINS)}")
    provider = await flow_provider(org_id)
    try:
        prices = await provider.get_prices(coin)
        amount, rate = coin_amount(charged_cents, invoice.currency, prices, coin)
        pr = await provider.create_payment_request(
            network=network,
            currency=coin,
            amount=amount,
            reference=f"flow:{invoice.id}",
            description=f"Sale {invoice.number}",
            expires_in_minutes=REQUEST_MINUTES,
        )
    except FlowError as exc:
        raise HTTPException(exc.status if 400 <= exc.status < 500 else 502, str(exc)) from exc
    invoice.flow_request_id = pr["id"]
    invoice.flow_amount = pr["amount"]
    invoice.flow_currency = coin
    invoice.flow_network = network
    invoice.flow_rate = rate
    return till_view(pr, rate)


def till_view(pr: dict, rate: str) -> dict:
    uri = pr.get("paymentUri") or ""
    # The QR opens the payer's wallet with token, network, address and the
    # exact amount filled in; without a link (older Flow), just the address.
    qr = segno.make(uri or pr["address"], error="m").svg_inline(scale=5, border=2)
    return {
        "request_id": pr["id"],
        "address": pr["address"],
        "amount": pr["amount"],
        "currency": pr["currency"],
        "network": pr["network"],
        "expires_at": pr["expiresAt"],
        "payment_uri": uri,
        "qr_svg": qr,
        "rate": rate,
    }


async def settle_flow_sale(session: AsyncSession, org_id: str, invoice: Invoice) -> None:
    """Asks Flow about a till sale's payment request and records the result
    once (the till's poll and Cancel both end here). Commits when it changes
    anything."""
    if invoice.status != "pending" or not invoice.flow_request_id:
        return
    provider = await flow_provider(org_id)
    pr = await provider.get_payment_request(invoice.flow_request_id)
    # Only the request Friday opened for this sale, for this sale's reference.
    if pr.get("id") != invoice.flow_request_id or pr.get("reference") != f"flow:{invoice.id}":
        log.warning("flow request %s does not belong to sale %s", pr.get("id"), invoice.number)
        return
    invoice = await session.get(Invoice, invoice.id, with_for_update=True, populate_existing=True)
    if invoice is None or invoice.status != "pending":
        await session.commit()
        return
    now = datetime.now(UTC)
    status = pr.get("status")
    if status == "paid":
        await session.refresh(invoice, attribute_names=["lines"])
        charged_cents = sum(line.total_cents for line in invoice.lines)
        session.add(Payment(org_id=uuid.UUID(org_id), invoice_id=invoice.id, amount_cents=charged_cents, method="flow", received_at=now))
        invoice.status = "paid"
        invoice.updated_at = now
        await session.flush()
        await session.refresh(invoice, attribute_names=["lines", "payments"])
        await publish_pos_sale_recorded(org_id, invoice, charged_cents, session=session)
        await publish_invoice_paid(org_id, invoice, charged_cents, invoice_lines_payload(invoice), session=session)
        await session.commit()
    elif status in ("expired", "cancelled"):
        invoice.status = "void"
        invoice.updated_at = now
        await session.commit()
    else:
        await session.commit()


async def cancel_flow_sale(session: AsyncSession, org_id: str, invoice: Invoice) -> str:
    """The customer won't pay after all. Checked with Flow first, so a sale
    they did pay is kept; otherwise the request is cancelled at Flow (a late
    payment can no longer match it) and the sale is void."""
    await settle_flow_sale(session, org_id, invoice)
    invoice = await session.get(Invoice, invoice.id, with_for_update=True, populate_existing=True)
    if invoice.status != "pending":
        return invoice.status
    try:
        await (await flow_provider(org_id)).cancel_payment_request(invoice.flow_request_id)
    except FlowError as exc:
        # Paid in the meantime: Flow refuses to cancel a paid request.
        log.warning("flow cancel %s: %s", invoice.flow_request_id, exc)
        await session.commit()
        await settle_flow_sale(session, org_id, invoice)
        return (await session.get(Invoice, invoice.id, populate_existing=True)).status
    invoice.status = "void"
    invoice.updated_at = datetime.now(UTC)
    await session.commit()
    return "void"


# --- Invoices: a USDC pay link (pay_requests.py's provider interface) -------

# Flow requests live at most 24 h; the pay page renews an expired one.
LINK_MINUTES = 24 * 60


def pay_page(org_id: str, invoice_id: str) -> str:
    """The public page with the QR and exact amount (web /pay/usdc)."""
    from friday_common.public import web_url

    base = web_url()
    return f"{base}/pay/usdc?o={org_id}&i={invoice_id}" if base else ""


class FlowPayRequests:
    """Flow as an invoice pay-request provider, the same calls as Paystack,
    Stripe and Pesapal (create, status, cancel) so pay_requests.py's
    scheduled checks settle it the same way. The invoice is priced in
    USDC at Flow's rate when the request opens."""

    def __init__(self, config: dict):
        self.client = FlowProvider(config)

    async def create_pay_request(self, amount_cents: int, currency: str, *, email: str, name: str, description: str,
                                 reference: str, due_days: int, metadata: dict) -> dict:
        prices = await self.client.get_prices("USDC")
        amount, _rate = coin_amount(amount_cents, currency, prices, "USDC")
        pr = await self.client.create_payment_request(
            network=DEFAULT_NETWORK, currency="USDC", amount=amount, reference=f"flow:{reference}",
            description=description, expires_in_minutes=LINK_MINUTES,
        )
        return {"ref": pr["id"], "url": pay_page(metadata.get("org_id", ""), metadata.get("invoice_id", ""))}

    async def pay_request_status(self, ref: str) -> dict:
        pr = await self.client.get_payment_request(ref)
        paid = pr.get("status") == "paid"
        # -1: the invoice amount the request was opened for (the coins were priced from it).
        return {"paid": paid, "amount": -1 if paid else 0, "currency": ""}

    async def cancel_pay_request(self, ref: str) -> None:
        try:
            await self.client.cancel_payment_request(ref)
        except FlowError as exc:
            log.warning("flow cancel %s: %s", ref, exc)
