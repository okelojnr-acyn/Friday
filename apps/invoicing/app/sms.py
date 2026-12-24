"""Texts to customers (SMS through Africa's Talking or Talk Sasa, owner's
"SMS provider decision", 2026-11-28). Three uses, each only when the
business connected SMS in Apps & integrations (both connected: Talk Sasa
sends; disconnect it to go back to Africa's Talking):

- online shop orders: placed, paid, ready, cancelled (the kernel sends
  inventory.shop_order.updated here as well as to the shopper's email);
- a sent invoice's pay link (POST /invoices/{id}/sms);
- a till receipt (POST /pos/sales/{number}/sms).

Cost control: each event is texted once (`key`, unique per business), at
most `daily_cap` texts a day (default 200), one part where it fits (160
characters, links kept whole), and the adapter retries a 5xx once, never
in a loop. Delivery reports (Africa's Talking only; Talk Sasa documents no
callback): POST /external/webhooks/africastalking?org=.
"""

import logging
import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from friday_common import (
    Principal,
    get_current_principal,
    get_integration_config,
    get_org_session,
    get_settings,
    require_kernel_token,
    set_org_context,
)
from friday_common.access import Scope, require
from friday_common.db import get_session
from friday_common.integrations import AfricasTalkingProvider, FridayHostSmsProvider, TalkSasaProvider
from friday_common.integrations.africastalking import fit_sms
from friday_common.phone import e164
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from .models import Customer, SmsMessage

logger = logging.getLogger("friday.invoicing.sms")
router = APIRouter(tags=["sms"])
DEFAULT_CAP = 200

# What send() says; the routes turn the last four into errors.
SENT, DUPLICATE, NOT_CONNECTED, BAD_PHONE, CAPPED, FAILED = "sent", "duplicate", "not_connected", "bad_phone", "capped", "failed"


async def sms_config(org_id: str) -> dict:
    """The connected SMS provider's config plus "provider"; {} if none.
    Both connected: Talk Sasa (one fixed rule, no setting to get wrong)."""
    config = await get_integration_config(org_id, "talksasa")
    if config.get("api_token") and config.get("sender_id"):
        return {**config, "provider": "talksasa"}
    config = await get_integration_config(org_id, "africastalking")
    if config.get("username") and config.get("api_key"):
        return {**config, "provider": "africastalking"}
    # Last: Friday Host's own account, paid from its credits (KES 1 a part).
    config = await get_integration_config(org_id, "fridayhost_sms")
    return {**config, "provider": "fridayhost_sms"} if config.get("api_key") else {}


def provider(config: dict):
    match config.get("provider"):
        case "talksasa":
            return TalkSasaProvider(config)
        case "fridayhost_sms":
            return FridayHostSmsProvider(config)
    return AfricasTalkingProvider(config)


async def business(org_id: str) -> tuple[str, str]:
    """The business's name and currency for the text, ("", "") if the
    kernel can't say (an older kernel answers only the time zone)."""
    settings = get_settings()
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(
                f"{settings.kernel_internal_url}/orgs/{org_id}/time-zone",
                headers={"Authorization": f"Bearer {settings.kernel_events_token}"},
            )
            resp.raise_for_status()
            body = resp.json()
        return str(body.get("name") or ""), str(body.get("currency") or "")
    except (httpx.HTTPError, ValueError):
        return "", ""


def money(cents: int, currency: str) -> str:
    return f"{currency} {cents / 100:,.2f}".strip()


def compose(shop: str, text: str, link: str = "") -> str:
    """"Shop: text link", the text cut to fit one SMS around the whole link."""
    body = f"{shop}: {text}" if shop else text
    if not link:
        return fit_sms(body)
    return fit_sms(body, max(40, 160 - len(link) - 1)) + " " + link


def _cap(config: dict) -> int:
    try:
        return max(0, int(config.get("daily_cap") or DEFAULT_CAP))
    except (TypeError, ValueError):
        return DEFAULT_CAP


async def send(session: AsyncSession, org_id: str, key: str, phone: str, message: str, config: dict | None = None) -> str:
    """Texts `message` to `phone` once per `key`. `session` is scoped to
    `org_id`; it is committed. Never raises for the provider's sake."""
    config = config if config is not None else await sms_config(org_id)
    if not config:
        return NOT_CONNECTED
    to = e164(phone)
    if not to:
        return BAD_PHONE
    oid = uuid.UUID(org_id)
    now = datetime.now(UTC)
    sent_today = await session.scalar(
        select(func.count()).select_from(SmsMessage).where(SmsMessage.org_id == oid, SmsMessage.created_at >= now - timedelta(days=1))
    )
    if (sent_today or 0) >= _cap(config):
        logger.warning("sms cap reached for %s", org_id)
        return CAPPED
    claimed = await session.scalar(
        insert(SmsMessage)
        .values(id=uuid.uuid4(), org_id=oid, key=key, phone=to, message=message, created_at=now)
        .on_conflict_do_nothing(index_elements=["org_id", "key"])
        .returning(SmsMessage.id)
    )
    await session.commit()  # claimed before sending, so a second click can't send it too
    if claimed is None:
        return DUPLICATE
    try:
        out = await provider(config).send(to, message)
    except Exception as exc:  # noqa: BLE001 -- a text never fails what triggered it
        logger.warning("sms %s failed: %s", key, exc)
        # Not sent: free the key so staff can try again (nothing retries by itself).
        await session.execute(delete(SmsMessage).where(SmsMessage.id == claimed))
        await session.commit()
        return FAILED
    await session.execute(
        update(SmsMessage)
        .where(SmsMessage.id == claimed)
        .values(provider_id=out["message_id"], status=out["status"] or "sent", cost=out["cost"])
    )
    await session.commit()
    return SENT


def raise_for(result: str) -> None:
    """For a route a person clicked: say why nothing was sent."""
    if result == NOT_CONNECTED:
        raise HTTPException(400, "connect SMS (Africa's Talking or Talk Sasa) in Apps & integrations first")
    if result == BAD_PHONE:
        raise HTTPException(422, "that phone number doesn't look right; type it like 0712 345 678")
    if result == CAPPED:
        raise HTTPException(429, "today's SMS limit is reached; raise it in Apps & integrations, SMS")
    if result == FAILED:
        raise HTTPException(502, "the SMS provider didn't send it; check the account's balance and try again")


def _ready(config: dict, phone: str) -> str:
    """Before making a pay link or looking a sale up: can it be texted?"""
    return NOT_CONNECTED if not config else BAD_PHONE if not e164(phone) else SENT


SHOP_LINES = {
    "placed": "order {n} of {t} received, not paid yet. We'll text you once your payment is confirmed.",
    "paid": "order {n} is paid ({t}). We're getting it ready.",
    "ready": "order {n} is ready to collect.",
    "cancelled": "order {n} is cancelled. If you paid, the money is coming back to you.",
}


@router.post("/internal/webhooks/shop-order-sms", dependencies=[Depends(require_kernel_token)])
async def shop_order_sms(body: dict, session: AsyncSession = Depends(get_session)):
    """inventory.shop_order.updated: text the shopper, once per order and
    state. Always 200, so the kernel never retries a text."""
    o = body.get("payload") or {}
    org_id = str(body.get("org_id") or "")
    line = SHOP_LINES.get(str(o.get("status")))
    if not (org_id and line and o.get("phone") and o.get("number")):
        return {"sms": "skipped"}
    config = await sms_config(org_id)
    if not config:
        return {"sms": NOT_CONNECTED}
    if o["status"] == "ready" and o.get("fulfilment") == "delivery":
        line = "order {n} is on its way to you."
    if o.get("fulfilment") == "donation":
        if o["status"] != "paid":
            return {"sms": "skipped"}
        line = "thank you for your donation of {t} ({n})."
    shop, currency = await business(org_id)
    text = compose(shop, line.format(n=o["number"], t=money(int(o.get("total_cents") or 0), currency)))
    await set_org_context(session, org_id)
    if o["status"] == "placed" and await _placed_last_hour(session, org_id, str(o["phone"])) >= PLACED_PER_HOUR:
        return {"sms": "skipped"}  # anyone can place an order: don't let them flood a stranger's phone
    return {"sms": await send(session, org_id, f"shop:{o['number']}:{o['status']}", str(o["phone"]), text, config)}


PLACED_PER_HOUR = 3


class SignInCode(BaseModel):
    org_id: uuid.UUID
    phone: str = Field(max_length=32)
    text: str = Field(min_length=1, max_length=160)


@router.post("/internal/sign-in-code", dependencies=[Depends(require_kernel_token)])
async def sign_in_code(body: SignInCode, session: AsyncSession = Depends(get_session)):
    """The kernel texts a sign-in code (or a code to add a phone) through
    this business's SMS (kernel/internal/auth/phone.go): its own provider,
    its daily cap and its SMS log, like any other text. The kernel keeps
    the code's own limits. Always 200 with what happened."""
    org_id = str(body.org_id)
    await set_org_context(session, org_id)
    shop, _ = await business(org_id)
    # A unique key: each code is its own text, never deduplicated away.
    return {"sms": await send(session, org_id, f"signin:{uuid.uuid4()}", body.phone, compose(shop, body.text))}


async def _placed_last_hour(session: AsyncSession, org_id: str, phone: str) -> int:
    to = e164(phone)
    if not to:
        return 0  # send() answers bad_phone
    return await session.scalar(
        select(func.count()).select_from(SmsMessage).where(
            SmsMessage.org_id == uuid.UUID(org_id),
            SmsMessage.phone == to,
            SmsMessage.key.like("shop:%:placed"),
            SmsMessage.created_at >= datetime.now(UTC) - timedelta(hours=1),
        )
    ) or 0


class SmsIn(BaseModel):
    # Empty: the customer's phone on file.
    phone: str = Field(default="", max_length=20)


async def text_pay_link(session, org_id: str, inv, customer, phone: str, staff_email: str, key: str, what: str = "") -> str:
    """Texts a sent invoice's pay link: the pay request's page, else a new
    Paystack page for the balance when Paystack is connected, else the
    amount alone. What send() says; once per `key`."""
    from .main import start_paystack_checkout  # main imports this module

    config = await sms_config(org_id)
    ready = _ready(config, phone)
    if ready != SENT:
        return ready
    link = inv.pay_request_url
    if not link and inv.balance_cents > 0 and (await get_integration_config(org_id, "paystack")).get("secret_key"):
        link = await start_paystack_checkout(
            org_id, inv, inv.balance_cents, customer.email if customer else "", staff_email, f"Invoice {inv.number}"
        )
        await session.commit()
    shop, _ = await business(org_id)
    text = f"{what or 'invoice ' + inv.number} for {money(inv.balance_cents, inv.currency)}" + (". Pay here:" if link else ".")
    return await send(session, org_id, key, phone, compose(shop, text, link), config)


@router.post("/invoices/{invoice_id}/sms")
async def text_invoice(
    invoice_id: uuid.UUID,
    body: SmsIn,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("invoices.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """Texts a sent invoice's pay link to the customer: the pay request's
    page, else a new Paystack page for the balance when Paystack is
    connected, else the amount alone. Once per invoice and number."""
    from .main import _get_invoice  # main imports this module

    inv = await _get_invoice(session, principal, invoice_id, scope=scope)
    if inv.status != "sent":
        raise HTTPException(400, "send the invoice first; only a sent invoice is texted")
    customer = await session.get(Customer, inv.customer_id) if inv.customer_id else None
    phone = body.phone.strip() or (customer.phone if customer else "")
    if not phone:
        raise HTTPException(422, "this customer has no phone saved; type one")
    result = await text_pay_link(session, principal.org_id, inv, customer, phone, principal.email or "", f"invoice:{inv.id}:{e164(phone)}")
    if result == DUPLICATE:
        raise HTTPException(409, "this invoice was already texted to that number")
    raise_for(result)
    return {"sent_to": e164(phone)}


@router.post("/pos/sales/{number}/sms")
async def text_receipt(
    number: str,
    body: SmsIn,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("pos.sell")),
    session: AsyncSession = Depends(get_org_session),
):
    """A short till receipt by text: shop, total, receipt number and
    KRA's check link once the sale is filed. Once per sale and number."""
    from friday_common.etims.kernel import get_etims_config

    from .etims_routes import receipt_check_url
    from .main import _get_pos_sale  # main imports this module
    from .registers import at_place

    config = await sms_config(principal.org_id)
    raise_for(_ready(config, body.phone))
    try:
        inv = await _get_pos_sale(session, principal, number)
    except HTTPException:
        raise HTTPException(404, "the sale isn't saved yet; try again in a moment") from None
    at_place(scope, inv.location_id, "that sale")
    link = receipt_check_url(inv, await get_etims_config(principal.org_id))
    shop, _ = await business(principal.org_id)
    text = f"receipt {number.upper()}, {money(inv.grand_total_cents, inv.currency)}. Thank you!" + (" Check:" if link else "")
    result = await send(session, principal.org_id, f"receipt:{inv.id}:{e164(body.phone)}", body.phone, compose(shop, text, link), config)
    if result == DUPLICATE:
        raise HTTPException(409, "this receipt was already texted to that number")
    raise_for(result)
    return {"sent_to": e164(body.phone)}


@router.post("/external/webhooks/africastalking")
async def africastalking_report(request: Request, org: uuid.UUID = Query(...), session: AsyncSession = Depends(get_session)):
    """Africa's Talking's delivery report (form fields id, status, ...),
    set as the callback URL in its dashboard with ?org=<business id>. Only
    a message this business sent changes, and only its status: nothing is
    trusted beyond that."""
    form = {k: v[0] for k, v in parse_qs((await request.body()).decode("utf-8", "replace")).items()}
    message_id, status = form.get("id", "").strip(), form.get("status", "").strip()[:40]
    if message_id and status:
        await set_org_context(session, str(org))
        await session.execute(
            update(SmsMessage).where(SmsMessage.org_id == org, SmsMessage.provider_id == message_id).values(status=status)
        )
        await session.commit()
    return {"ok": True}
