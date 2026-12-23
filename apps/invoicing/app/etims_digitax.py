"""Automatic eTIMS filing through DigiTax (docs/ETIMS.md, INTEGRATIONS.md#digitax).

Requests never call DigiTax: a sale, invoice or credit note only becomes
eligible (etims_routes._in_scope), and a background loop sends it:

- every 30 s, per business with DigiTax on (kernel /internal/etims-digitax),
  oldest first, at most one request at a time per business;
- the document is marked `pending` before it is sent; DigiTax's 201 means
  queued, so it stays `pending` until DigiTax says COMPLETED (`submitted`,
  shown as Filed) or FAILED (`failed`, KRA's message kept);
- Friday's own number is `trader_invoice_number`: a resend after a lost
  answer gets 409 and is matched through GET /sales, never filed twice;
- DigiTax down: tried again after 1 min, 5 min, 30 min, 2 h, then every 6 h;
- a credit note waits until its sale is filed (it needs the sale's DigiTax id);
- DigiTax's signed `sale.sync` callback, then GET /sales/{id} (the body is
  never trusted); a document still pending after 10 minutes is asked about.

Only with ETIMS_AUTOMATION=1 on the server.
"""

import asyncio
import json
import logging
import uuid
from datetime import UTC, datetime, timedelta

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from friday_common import first_delivery, set_org_context
from friday_common.db import get_session
from friday_common.etims import DigitaxClient, DigitaxError
from friday_common.etims.digitax import credit_note_body, sale_body, verify_webhook
from friday_common.etims.kernel import automation_on, get_etims_config
from friday_common.etims.payload import NAIROBI
from friday_common.public import kernel_url
from friday_common.settings import get_settings
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from .etims_routes import _in_scope, _originals, document_for, is_credit_note
from .models import Invoice

log = logging.getLogger("friday.invoicing.etims")

hooks = APIRouter(prefix="/external/webhooks", tags=["external-webhooks"])

BACKOFF = (60, 300, 1800, 7200)  # then every 6 h
LONG_WAIT = 21600
POLL_AFTER = 600  # ask about a pending document after 10 minutes
LEASE = timedelta(minutes=2)


def backoff(attempts: int) -> timedelta:
    """The wait after the n-th failed try (n >= 1)."""
    return timedelta(seconds=BACKOFF[attempts - 1] if 1 <= attempts <= len(BACKOFF) else LONG_WAIT)


def digitax_on(cfg: dict) -> bool:
    """This business files through DigiTax and the server allows it
    (the kernel's `enabled` already includes ETIMS_AUTOMATION)."""
    return cfg.get("mode") == "digitax" and bool(cfg.get("enabled")) and bool(cfg.get("digitax_api_key"))


def callback_url(cfg: dict, org: uuid.UUID) -> str:
    """Where DigiTax posts sale.sync; "" (poll only) without a public https address."""
    base = (cfg.get("public_url") or kernel_url() or "").rstrip("/")
    return f"{base}/external/webhooks/digitax/{org}" if base.startswith("https://") else ""


def apply_sale(inv: Invoice, sale: dict, now: datetime) -> str:
    """Store what DigiTax says about the document; returns filed, failed or sent."""
    inv.etims_via = "digitax"
    inv.etims_provider_ref = str(sale.get("id") or inv.etims_provider_ref)
    status = str(sale.get("status") or "PENDING").upper()
    if status == "COMPLETED":
        serial = str(sale.get("serial_number") or "")
        number = str(sale.get("invoice_number") or sale.get("receipt_number") or "")
        inv.etims_status = "submitted"
        inv.etims_invoice_no = f"{serial}/{number}" if serial and number else number
        inv.etims_serial_no = serial
        inv.etims_receipt_sign = str(sale.get("receipt_signature") or "")
        inv.etims_internal_data = str(sale.get("internal_data") or "")
        inv.etims_sdc_time = f"{sale.get('date') or ''} {sale.get('time') or ''}".strip()
        inv.etims_url = str(sale.get("etims_url") or "")
        inv.etims_filed_at = now
        inv.etims_filed_by = "DigiTax (automatic)"
        inv.etims_error = ""
        inv.etims_next_attempt_at = None
        return "filed"
    if status == "FAILED":
        inv.etims_status = "failed"
        inv.etims_error = str(sale.get("kra_response_message") or "KRA refused it")[:500]
        inv.etims_next_attempt_at = None
        return "failed"
    inv.etims_status = "pending"
    inv.etims_next_attempt_at = now + max(timedelta(seconds=POLL_AFTER), backoff(inv.etims_attempts))
    return "sent"


def _document(inv: Invoice, cfg: dict):
    """The sale as etims_routes lays it out, each item's barcode the Friday
    product id (DigiTax knows items by barcode; a return names the same)."""
    doc = document_for(inv, cfg)
    for out, line in zip(doc.lines, [li for li in inv.lines if not li.is_adjustment]):
        out.barcode = str(line.product_id or "")
    return doc


async def _claim(session: AsyncSession, inv_id: uuid.UUID, now: datetime) -> bool:
    """Lease the document for a moment, so two workers never send it at once."""
    row = await session.execute(
        update(Invoice)
        .where(
            Invoice.id == inv_id,
            or_(Invoice.etims_next_attempt_at.is_(None), Invoice.etims_next_attempt_at <= now),
        )
        .values(etims_next_attempt_at=now + LEASE)
        .returning(Invoice.id)
    )
    claimed = row.first() is not None
    await session.commit()
    return claimed


async def send_one(session: AsyncSession, org: uuid.UUID, inv: Invoice, cfg: dict, client: DigitaxClient, now: datetime) -> str:
    """One try for one document: send it, or ask about it if DigiTax has it.
    Returns sent, filed, failed or waiting."""
    try:
        if inv.etims_provider_ref:
            inv.etims_attempts += 1
            sale = await client.get_sale(inv.etims_provider_ref)
        else:
            sale_id = ""
            if is_credit_note(inv):
                orig = (await _originals(session, org, [inv])).get(inv.source_ref or "")
                if orig is None or orig.etims_status != "submitted":
                    inv.etims_next_attempt_at = now + timedelta(seconds=BACKOFF[0])
                    return "waiting"  # the sale goes first
                if orig.etims_via != "digitax" or not orig.etims_provider_ref:
                    inv.etims_error = "the sale was filed outside DigiTax; file this credit note in the eTIMS portal"
                    inv.etims_next_attempt_at = now + timedelta(seconds=LONG_WAIT)
                    return "waiting"
                sale_id = orig.etims_provider_ref
            inv.etims_attempts += 1
            inv.etims_status = "pending"
            inv.etims_via = "digitax"
            await session.commit()  # pending before it leaves, so a crash resends the same number
            doc = _document(inv, cfg)
            cb = callback_url(cfg, org)
            try:
                if sale_id:
                    sale = await client.create_credit_note(credit_note_body(doc, sale_id, cb))
                else:
                    sale = await client.create_sale(sale_body(doc, cb))
            except DigitaxError as exc:
                if exc.status != 409:
                    raise
                # Already with DigiTax (an earlier answer was lost): find it.
                start = doc.issued_at.astimezone(NAIROBI).date()
                found = await client.find_sale(inv.number, start, max(start, now.astimezone(NAIROBI).date()))
                if found is None:
                    raise
                sale = found
    except DigitaxError as exc:
        inv.etims_error = exc.message[:500]
        if exc.transient or exc.status == 409:
            inv.etims_next_attempt_at = now + backoff(max(inv.etims_attempts, 1))
            return "waiting"
        inv.etims_status = "failed"
        inv.etims_next_attempt_at = None
        return "failed"
    return apply_sale(inv, sale, now)


async def sweep(session: AsyncSession, org: uuid.UUID, cfg: dict, client: DigitaxClient, limit: int = 50, now: datetime | None = None) -> dict:
    """Every due document of one business, oldest first (credit notes
    wait for their sale)."""
    now = now or datetime.now(UTC)
    invs = (
        await session.execute(
            select(Invoice)
            .where(
                Invoice.org_id == org,
                _in_scope(),
                Invoice.etims_status.in_(("unfiled", "pending")),
                or_(Invoice.etims_next_attempt_at.is_(None), Invoice.etims_next_attempt_at <= now),
            )
            .order_by(func.coalesce(Invoice.issued_at, Invoice.created_at))
            .limit(limit)
        )
    ).scalars().all()
    counts = {"sent": 0, "filed": 0, "failed": 0, "waiting": 0}
    for inv in invs:
        if not await _claim(session, inv.id, now):
            continue
        await session.refresh(inv)
        await session.refresh(inv, attribute_names=["lines", "payments"])
        counts[await send_one(session, org, inv, cfg, client, now)] += 1
        await session.commit()
    return counts


async def _digitax_orgs() -> list[str]:
    s = get_settings()
    async with httpx.AsyncClient(timeout=5.0) as http:
        resp = await http.get(f"{s.kernel_internal_url}/etims-digitax", headers={"Authorization": f"Bearer {s.kernel_events_token}"})
    if resp.status_code == 404:
        return []  # a kernel from before DigiTax
    resp.raise_for_status()
    return [str(o) for o in resp.json().get("org_ids") or []]


async def run_digitax(interval_seconds: float = 30.0) -> None:
    """Background loop (started with the app when ETIMS_AUTOMATION=1)."""
    while True:
        try:
            for org in await _digitax_orgs():
                cfg = await get_etims_config(org)
                if not digitax_on(cfg):
                    continue
                async for session in get_session():
                    await set_org_context(session, org)
                    out = await sweep(session, uuid.UUID(org), cfg, DigitaxClient(cfg["digitax_api_key"]))
                    from . import etims_health  # it imports etims_routes, which imports this module

                    await etims_health.record(session, uuid.UUID(org), "digitax")
                    if any(out.values()):
                        log.info("eTIMS via DigiTax for %s: %s", org, out)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 -- keep the loop alive
            log.warning("DigiTax loop: %s", exc)
        await asyncio.sleep(interval_seconds)


@hooks.post("/digitax/{org_id}")
async def digitax_callback(org_id: uuid.UUID, request: Request, session: AsyncSession = Depends(get_session)):
    """DigiTax's sale.sync. Signed with the business's webhook secret
    (Standard Webhooks); then GET /sales/{id} says what happened. Anything
    not for us gets a 200, so DigiTax stops retrying it."""
    raw = await request.body()
    cfg = await get_etims_config(str(org_id))
    if not cfg:
        raise HTTPException(503, "couldn't reach settings, try again")
    if not digitax_on(cfg) or not cfg.get("digitax_webhook_secret"):
        return {"ok": True}
    if not verify_webhook(cfg["digitax_webhook_secret"], request.headers, raw):
        raise HTTPException(401, "bad signature")
    try:
        body = json.loads(raw)
    except ValueError:
        return {"ok": True}
    if not isinstance(body, dict) or body.get("event") != "sale.sync":
        return {"ok": True}
    data = body.get("data") if isinstance(body.get("data"), dict) else {}
    sale_id = str(data.get("digitax_id") or data.get("id") or "")
    number = str(data.get("trader_invoice_number") or "")
    await set_org_context(session, str(org_id))
    if not await first_delivery(session, {"id": f"digitax:{request.headers.get('webhook-id', '')}"}):
        return {"ok": True}
    match = [Invoice.number == number] if number else []
    if sale_id:
        match.append(Invoice.etims_provider_ref == sale_id)
    inv = None
    if match:
        inv = (await session.execute(select(Invoice).where(Invoice.org_id == org_id, or_(*match)))).scalars().first()
    ref = sale_id or (inv.etims_provider_ref if inv else "")
    if inv is None or inv.etims_status == "submitted" or not ref:
        await session.commit()
        return {"ok": True}
    try:
        sale = await DigitaxClient(cfg["digitax_api_key"]).get_sale(ref)
    except DigitaxError as exc:
        log.warning("DigiTax callback for %s: %s", inv.number, exc)
        raise HTTPException(503, "couldn't confirm with DigiTax, try again") from None
    if sale.get("trader_invoice_number") not in (None, inv.number):
        await session.commit()
        return {"ok": True}  # not this document
    apply_sale(inv, sale, datetime.now(UTC))
    await session.commit()
    return {"ok": True}
