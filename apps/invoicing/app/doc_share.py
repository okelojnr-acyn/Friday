"""A private link to an invoice or quote for the customer (web /invoice):
the document in the business's own look (web invoiceDocument.ts), opened
without signing in. The link carries the business id and a random 192-bit
token (`share_token`); staff make it once, copy it, and can withdraw it,
which also kills every copy sent. The public answer holds only what the
printed document shows."""

import secrets
import uuid

import httpx
from fastapi import APIRouter, Depends, HTTPException
from friday_common import Principal, get_current_principal, get_org_session, get_settings, set_org_context
from friday_common.access import Scope, require
from friday_common.db import get_session
from friday_common.etims.kernel import automation_on, get_etims_config
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .etims_routes import receipt_etims
from .models import Customer, Invoice
from .schemas import InvoiceOut

router = APIRouter(tags=["share"])
external_router = APIRouter(prefix="/external/webhooks", tags=["external-webhooks"])


@router.post("/invoices/{invoice_id}/share")
async def share_invoice(
    invoice_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("invoices.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """The customer link's parts for an invoice or quote, made once."""
    from .main import _doc_allowed  # main imports this module

    inv = await session.get(Invoice, invoice_id)
    if inv is None or str(inv.org_id) != principal.org_id or not _doc_allowed(scope, inv):
        raise HTTPException(404, "not found")
    if inv.status == "draft":
        raise HTTPException(400, "send it first; a draft isn't shared")
    if not inv.share_token:
        inv.share_token = secrets.token_urlsafe(24)
        await session.commit()
    return {"org": principal.org_id, "token": inv.share_token}


@router.delete("/invoices/{invoice_id}/share", status_code=204)
async def unshare_invoice(
    invoice_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("invoices.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """Withdraws the customer link: every copy sent stops opening."""
    from .main import _doc_allowed

    inv = await session.get(Invoice, invoice_id)
    if inv is None or str(inv.org_id) != principal.org_id or not _doc_allowed(scope, inv):
        raise HTTPException(404, "not found")
    inv.share_token = None
    await session.commit()


async def brand(org_id: str) -> dict:
    """The business's name, look and tax details (kernel internal); {} if
    the kernel can't say (an older kernel answers name and currency only)."""
    settings = get_settings()
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(
                f"{settings.kernel_internal_url}/orgs/{org_id}/time-zone",
                headers={"Authorization": f"Bearer {settings.kernel_events_token}"},
            )
            resp.raise_for_status()
            return resp.json()
    except (httpx.HTTPError, ValueError):
        return {}


DOC_FIELDS = (
    "number",
    "kind",
    "status",
    "currency",
    "created_at",
    "due_at",
    "valid_until",
    "lines",
    "subtotal_cents",
    "tax_cents",
    "total_cents",
    "paid_cents",
    "balance_cents",
    "pay_request_url",
    "etims_receipt",
)
LINE_FIELDS = (
    "description",
    "quantity",
    "unit_price_cents",
    "tax_rate_bp",
    "discount_bp",
    "total_cents",
    "tax_cents",
)


@external_router.get("/invoice-doc")
async def invoice_doc(o: str, t: str, session: AsyncSession = Depends(get_session)):
    """The shared document (web /invoice?o=&t=): no sign-in, found only by
    the business id and its token; a withdrawn or wrong token is 404."""
    try:
        org_id = str(uuid.UUID(o))
    except ValueError:
        raise HTTPException(404, "not found")
    if not 20 <= len(t) <= 64:
        raise HTTPException(404, "not found")
    await set_org_context(session, org_id)
    inv = await session.scalar(select(Invoice).where(Invoice.share_token == t))
    if (
        inv is None
        or str(inv.org_id) != org_id
        or not inv.share_token
        or not secrets.compare_digest(inv.share_token, t)
    ):
        raise HTTPException(404, "not found")
    out = InvoiceOut.from_model(inv)
    if automation_on():
        out.etims_receipt = receipt_etims(inv, await get_etims_config(org_id))
    doc = out.model_dump(mode="json", include=set(DOC_FIELDS))
    doc["lines"] = [{k: line[k] for k in LINE_FIELDS if k in line} for line in doc["lines"]]
    customer = await session.get(Customer, inv.customer_id) if inv.customer_id else None
    buyer = {"name": (customer.company or customer.name) if customer else ""}
    b = await brand(org_id)
    seller = {
        k: b.get(k, "")
        for k in (
            "name",
            "store_name",
            "logo_url",
            "logo_sha",
            "primary_color",
            "tax_pin",
            "address",
            "phone",
            "footer",
        )
    }
    return {"invoice": doc, "buyer": buyer, "seller": seller}
