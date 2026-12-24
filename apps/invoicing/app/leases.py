"""Rent for the Properties app (apps/properties): a let unit's tenant is
a customer here, its rent a monthly recurring invoice and its deposit a
one-off invoice, both with source "properties" and the lease's id as
source_ref. So every bill, pay link, reminder and receipt is Invoicing's.

Nothing in Friday runs a scheduler, so each rent template schedules its
own next bill (invoicing.recurring.due, delivered by the kernel when it
falls due); ending the lease stops it.
"""

import logging
import uuid
from datetime import UTC, date, datetime

from fastapi import APIRouter, Depends
from friday_common import first_delivery, publish_event, require_kernel_token, set_org_context
from friday_common.clock import business_tz, local_midnight
from friday_common.db import get_session
from friday_common.phone import e164, org_dial_code
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from . import sms, statements
from .models import Customer, Invoice, InvoiceLine

hooks = APIRouter(prefix="/internal/webhooks", tags=["webhooks"])
log = logging.getLogger("friday.invoicing.leases")


def first_due(start: date, due_day: int) -> date:
    """The first rent day on or after the lease starts (day 1 to 28)."""
    due_day = min(max(due_day, 1), 28)
    if start.day <= due_day:
        return start.replace(day=due_day)
    year, month = (start.year + 1, 1) if start.month == 12 else (start.year, start.month + 1)
    return date(year, month, due_day)


async def _tenant(session: AsyncSession, org: uuid.UUID, name: str, phone: str, email: str) -> Customer:
    """The customer with this phone or email, or a new one."""
    phone = e164(phone, await org_dial_code(str(org))) or phone.strip()
    email = email.strip().lower()
    same = ([Customer.phone == phone] if phone else []) + ([func.lower(Customer.email) == email] if email else [])
    if same:
        found = (
            await session.execute(select(Customer).where(Customer.org_id == org, or_(*same)).order_by(Customer.created_at))
        ).scalars().first()
        if found is not None:
            return found
    customer = Customer(
        org_id=org, name=name or "Tenant", phone=phone, email=email, payment_terms_days=0, created_at=datetime.now(UTC)
    )
    session.add(customer)
    await session.flush()
    return customer


async def _bill(session, org, customer, lease_id, currency, what, cents, due_at, now, recurring=False) -> Invoice:
    from .main import _advance  # main imports this module

    inv = Invoice(
        org_id=org,
        customer_id=customer.id,
        number=f"INV-{now:%Y%m}-{uuid.uuid4().hex[:6].upper()}",
        status="sent",
        currency=currency,
        source="properties",
        source_ref=lease_id,
        issued_at=now,
        due_at=due_at,
        recurring_interval="monthly" if recurring else "",
        next_recurrence_at=_advance(due_at, "monthly") if recurring else None,
        created_at=now,
        updated_at=now,
    )
    session.add(inv)
    await session.flush()
    session.add(InvoiceLine(org_id=org, invoice_id=inv.id, description=what, quantity=1, unit_price_cents=cents))
    await statements.schedule_reminders(session, str(org), inv)
    return inv


async def schedule_next(session: AsyncSession, inv: Invoice) -> None:
    await publish_event(
        "invoicing.recurring.due", str(inv.org_id), {"invoice_id": str(inv.id)}, session=session,
        deliver_at=inv.next_recurrence_at,
    )


@hooks.post("/lease-started", dependencies=[Depends(require_kernel_token)], status_code=204)
async def lease_started(body: dict, session: AsyncSession = Depends(get_session)):
    """properties.lease.started: the tenant, the first month's rent (which
    repeats monthly) and the deposit. Once per lease, however often the
    event comes."""
    org_id = body["org_id"]
    await set_org_context(session, org_id)
    if not await first_delivery(session, body):
        return
    p = body.get("payload", {})
    org, lease_id = uuid.UUID(org_id), str(p["lease_id"])
    billed = await session.scalar(
        select(Invoice.id).where(Invoice.org_id == org, Invoice.source == "properties", Invoice.source_ref == lease_id).limit(1)
    )
    if billed is not None:
        await session.commit()
        return
    now = datetime.now(UTC)
    tz = await business_tz(org_id)
    start = date.fromisoformat(p["start_on"])
    currency = (await sms.business(org_id))[1] or p.get("currency") or "USD"
    customer = await _tenant(session, org, p.get("tenant_name", ""), p.get("tenant_phone", ""), p.get("tenant_email", ""))
    unit = p.get("unit_title", "")
    rent = await _bill(
        session, org, customer, lease_id, currency, f"Rent: {unit}", int(p.get("rent_cents") or 0),
        local_midnight(first_due(start, int(p.get("due_day") or 1)), tz), now, recurring=True,
    )
    if int(p.get("deposit_cents") or 0) > 0:
        await _bill(session, org, customer, lease_id, currency, f"Deposit: {unit}", int(p["deposit_cents"]),
                    max(local_midnight(start, tz), now), now)
    await schedule_next(session, rent)
    await session.commit()


@hooks.post("/lease-ended", dependencies=[Depends(require_kernel_token)], status_code=204)
async def lease_ended(body: dict, session: AsyncSession = Depends(get_session)):
    """properties.lease.ended: no more rent bills. What's owed stays owed."""
    org_id = body["org_id"]
    await set_org_context(session, org_id)
    rows = await session.execute(
        select(Invoice).where(
            Invoice.org_id == uuid.UUID(org_id),
            Invoice.source == "properties",
            Invoice.source_ref == str(body.get("payload", {}).get("lease_id")),
            Invoice.recurring_interval != "",
        )
    )
    for inv in rows.scalars():
        inv.recurring_interval, inv.next_recurrence_at = "", None
    await session.commit()


@hooks.post("/recurring-due", dependencies=[Depends(require_kernel_token)], status_code=204)
async def recurring_due(body: dict, session: AsyncSession = Depends(get_session)):
    """invoicing.recurring.due: the template's next bill, if it's due and
    still repeating, then the one after is scheduled."""
    from .main import bill_next  # main imports this module

    org_id = body["org_id"]
    await set_org_context(session, org_id)
    if not await first_delivery(session, body):
        return
    template = await session.get(
        Invoice, uuid.UUID(body.get("payload", {})["invoice_id"]), with_for_update=True, populate_existing=True
    )
    if template is None or str(template.org_id) != org_id or not template.recurring_interval or template.next_recurrence_at is None:
        await session.commit()
        return
    if template.etims_status == "sample":  # trial sample data never bills again (kernel sampledata)
        await session.commit()
        return
    now = datetime.now(UTC)
    if template.next_recurrence_at <= now:
        await bill_next(session, template, now)
    await schedule_next(session, template)
    await session.commit()


@hooks.post("/rent-billed", dependencies=[Depends(require_kernel_token)], status_code=204)
async def rent_billed(body: dict, session: AsyncSession = Depends(get_session)):
    """invoicing.rent.billed (a lease's month, on its due day): texts the
    tenant the rent and its pay link, once per bill. Best effort: no SMS
    connected or no phone on file means no text, never an error."""
    org_id = body["org_id"]
    await set_org_context(session, org_id)
    if not await first_delivery(session, body):
        return
    inv = await session.get(Invoice, uuid.UUID(body.get("payload", {})["invoice_id"]))
    await session.commit()
    if inv is None or str(inv.org_id) != org_id or inv.status != "sent" or inv.balance_cents <= 0 or inv.customer_id is None:
        return
    customer = await session.get(Customer, inv.customer_id)
    if customer is None or not customer.phone:
        return
    try:
        result = await sms.text_pay_link(session, org_id, inv, customer, customer.phone, "", f"rent:{inv.id}", what="rent due today")
    except Exception as exc:  # noqa: BLE001 -- a pay link must never fail the delivery
        log.warning("rent text for %s failed: %s", inv.number, exc)
        return
    if result != sms.SENT:
        log.info("rent text for %s not sent: %s", inv.number, result)
