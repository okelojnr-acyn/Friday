"""Properties: landlords and letting agents (docs/PROPERTIES-AND-HIRE-PLAN.md
section 1). Three screens in landlord words: Units, Rent, Requests.

Money and people stay in the other apps, reached by events only:
- letting a unit publishes properties.lease.started; Invoicing makes the
  tenant a customer, bills the deposit once and the rent monthly (a
  recurring invoice with the lease as its source), so pay links,
  reminders and receipts are Invoicing's;
- ending a lease publishes properties.lease.ended (on the day it ends):
  Invoicing stops the rent and this app frees the unit;
- a viewing request publishes properties.viewing.requested: CRM opens a deal.

The Rent screen reads the lease's invoices from Invoicing itself
(GET /api/invoicing/invoices?source=properties).

/shop/* answers the kernel's shop token (internal/shop): vacant units
marked "Show on website", their photos, and viewing requests from the site.
"""

import hashlib
import uuid
from datetime import UTC, date, datetime
from html import escape as html_escape

import httpx

from fastapi import APIRouter, Depends, HTTPException, Query, Request as HttpRequest, Response
from friday_common import (
    Principal,
    create_app,
    first_delivery,
    get_current_principal,
    get_integration_config,
    get_org_session,
    get_session,
    publish_event,
    require_kernel_token,
    set_org_context,
)
from friday_common.access import Scope, require
from friday_common.clock import business_tz, local_date, local_midnight
from friday_common.integrations import IntegrationConfigUnavailable, ResendProvider
from friday_common.settings import get_settings
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import REQUEST_KINDS, REQUEST_STATUSES, UNIT_KINDS, LandlordPayout, Lease, Property, Request, Unit, UnitPhoto

app = create_app("friday-properties")

IMAGE_TYPES = {"image/webp", "image/jpeg", "image/png"}
MAX_PHOTO_BYTES = 800 * 1024  # the web shrinks a photo to 1600 px first
MAX_360_BYTES = 4 * 1024 * 1024  # a 360 photo keeps 4096 px across
MAX_PHOTOS = 12

READ, WRITE = "properties.read", "properties.write"
# A 360 tour link: https only, no spaces or quotes (it lands in a page's href).
TOUR_URL = r"^$|^https://[^\s\"'<>]+$"


def _org(principal: Principal) -> uuid.UUID:
    return uuid.UUID(principal.org_id)


# --- shapes -------------------------------------------------------------


class PropertyIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    area: str = Field(default="", max_length=120)


class UnitIn(BaseModel):
    property_id: uuid.UUID
    label: str = Field(min_length=1, max_length=80)
    kind: str = "rent"
    bedrooms: int = Field(default=0, ge=0, le=50)
    bathrooms: int = Field(default=0, ge=0, le=50)
    size_m2: int | None = Field(default=None, gt=0, le=1_000_000)
    rent_cents: int = Field(default=0, ge=0)
    deposit_cents: int = Field(default=0, ge=0)
    listed: bool = False
    tags: list[str] = Field(default_factory=list, max_length=20)
    description: str = Field(default="", max_length=4000)
    landlord_name: str = Field(default="", max_length=120)
    landlord_email: str = Field(default="", max_length=200, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")
    commission_bp: int = Field(default=0, ge=0, le=10_000)
    tour_url: str = Field(default="", max_length=500, pattern=TOUR_URL)


class UnitPatch(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=80)
    kind: str | None = None
    bedrooms: int | None = Field(default=None, ge=0, le=50)
    bathrooms: int | None = Field(default=None, ge=0, le=50)
    size_m2: int | None = Field(default=None, gt=0, le=1_000_000)
    rent_cents: int | None = Field(default=None, ge=0)
    deposit_cents: int | None = Field(default=None, ge=0)
    listed: bool | None = None
    tags: list[str] | None = Field(default=None, max_length=20)
    description: str | None = Field(default=None, max_length=4000)
    landlord_name: str | None = Field(default=None, max_length=120)
    landlord_email: str | None = Field(default=None, max_length=200, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")
    commission_bp: int | None = Field(default=None, ge=0, le=10_000)
    tour_url: str | None = Field(default=None, max_length=500, pattern=TOUR_URL)


class LetIn(BaseModel):
    """"Let this unit": the tenant, when, and the money. That's all."""

    tenant_name: str = Field(min_length=1, max_length=120)
    tenant_phone: str = Field(default="", max_length=30)
    tenant_email: str = Field(default="", max_length=200, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")
    start_on: date
    rent_cents: int | None = Field(default=None, ge=0)
    deposit_cents: int | None = Field(default=None, ge=0)
    due_day: int = Field(default=1, ge=1, le=28)
    # The business's currency, as the web knows it; Invoicing asks the kernel first.
    currency: str = Field(default="", max_length=3)


class EndIn(BaseModel):
    # Empty or today: ended now. Later: on notice until then.
    end_on: date | None = None


class RequestIn(BaseModel):
    kind: str
    unit_id: uuid.UUID | None = None
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(default="", max_length=30)
    email: str = Field(default="", max_length=200, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")
    wanted_at: datetime | None = None
    note: str = Field(default="", max_length=2000)


class RequestPatch(BaseModel):
    status: str | None = None
    cost_cents: int | None = Field(default=None, ge=0)


class ViewingIn(BaseModel):
    """A viewing request from the business's website."""

    unit_id: uuid.UUID
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(default="", max_length=30)
    email: str = Field(default="", max_length=200, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")
    wanted_at: datetime | None = None
    note: str = Field(default="", max_length=1000)


def _lease_out(lease: Lease) -> dict:
    return {
        "id": str(lease.id),
        "unit_id": str(lease.unit_id),
        "tenant_name": lease.tenant_name,
        "tenant_phone": lease.tenant_phone,
        "tenant_email": lease.tenant_email,
        "start_on": lease.start_on,
        "end_on": lease.end_on,
        "rent_cents": lease.rent_cents,
        "deposit_cents": lease.deposit_cents,
        "due_day": lease.due_day,
        "ended_at": lease.ended_at,
    }


def _unit_out(unit: Unit, prop: Property, photos: list, lease: Lease | None) -> dict:
    return {
        "id": str(unit.id),
        "property_id": str(unit.property_id),
        "property_name": prop.name,
        "area": prop.area,
        "label": unit.label,
        "kind": unit.kind,
        "bedrooms": unit.bedrooms,
        "bathrooms": unit.bathrooms,
        "size_m2": unit.size_m2,
        "rent_cents": unit.rent_cents,
        "deposit_cents": unit.deposit_cents,
        "status": unit.status,
        "listed": unit.listed,
        "tags": unit.tags,
        "description": unit.description,
        "landlord_name": unit.landlord_name,
        "landlord_email": unit.landlord_email,
        "commission_bp": unit.commission_bp,
        "tour_url": unit.tour_url,
        "photos": photos,
        "lease": _lease_out(lease) if lease else None,
    }


def _title(unit: Unit, prop: Property) -> str:
    return f"{unit.label}, {prop.name}"


def _clean_tags(tags: list[str]) -> list[str]:
    return [t.strip()[:40] for t in tags if t.strip()]


async def _photo_refs(session: AsyncSession, unit_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[dict]]:
    """Each unit's photos, without their bytes: {n, is_360, sha}."""
    out: dict[uuid.UUID, list[dict]] = {u: [] for u in unit_ids}
    if unit_ids:
        rows = await session.execute(
            select(UnitPhoto.unit_id, UnitPhoto.n, UnitPhoto.is_360, UnitPhoto.sha)
            .where(UnitPhoto.unit_id.in_(unit_ids))
            .order_by(UnitPhoto.unit_id, UnitPhoto.n)
        )
        for unit_id, n, is_360, sha in rows:
            out[unit_id].append({"n": n, "is_360": is_360, "sha": sha})
    return out


async def _owned_unit(session: AsyncSession, principal: Principal, unit_id: uuid.UUID, lock: bool = False) -> Unit:
    unit = await session.get(Unit, unit_id, with_for_update=lock)
    if unit is None or unit.org_id != _org(principal):
        raise HTTPException(404, "unit not found")
    return unit


async def _open_lease(session: AsyncSession, unit_id: uuid.UUID) -> Lease | None:
    return await session.scalar(select(Lease).where(Lease.unit_id == unit_id, Lease.ended_at.is_(None)))


# --- buildings and units ------------------------------------------------

router = APIRouter(tags=["properties"])


@router.get("/properties")
async def list_properties(
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    rows = await session.execute(select(Property).where(Property.org_id == _org(principal)).order_by(Property.name))
    return [{"id": str(p.id), "name": p.name, "area": p.area} for p in rows.scalars()]


@router.post("/properties", status_code=201)
async def add_property(
    body: PropertyIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    prop = Property(org_id=_org(principal), name=body.name.strip(), area=body.area.strip(), created_at=datetime.now(UTC))
    session.add(prop)
    await session.commit()
    return {"id": str(prop.id), "name": prop.name, "area": prop.area}


@router.patch("/properties/{property_id}")
async def rename_property(
    property_id: uuid.UUID,
    body: PropertyIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    prop = await session.get(Property, property_id)
    if prop is None or prop.org_id != _org(principal):
        raise HTTPException(404, "building not found")
    prop.name, prop.area = body.name.strip(), body.area.strip()
    await session.commit()
    return {"id": str(prop.id), "name": prop.name, "area": prop.area}


@router.delete("/properties/{property_id}", status_code=204)
async def remove_property(
    property_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Only an empty building: its units go first (and only units never let)."""
    prop = await session.get(Property, property_id)
    if prop is None or prop.org_id != _org(principal):
        raise HTTPException(404, "building not found")
    if await session.scalar(select(Unit.id).where(Unit.property_id == prop.id).limit(1)):
        raise HTTPException(409, "remove its units first")
    await session.delete(prop)
    await session.commit()


@router.get("/units")
async def list_units(
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """Every unit with its building, photos and running lease."""
    rows = (
        await session.execute(
            select(Unit, Property)
            .join(Property, Property.id == Unit.property_id)
            .where(Unit.org_id == _org(principal))
            .order_by(Property.name, Unit.label)
        )
    ).all()
    ids = [u.id for u, _ in rows]
    photos = await _photo_refs(session, ids)
    leases = {
        lease.unit_id: lease
        for lease in (
            await session.execute(select(Lease).where(Lease.org_id == _org(principal), Lease.ended_at.is_(None)))
        ).scalars()
    }
    return [_unit_out(u, p, photos[u.id], leases.get(u.id)) for u, p in rows]


@router.post("/units", status_code=201)
async def add_unit(
    body: UnitIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    if body.kind not in UNIT_KINDS:
        raise HTTPException(422, f"kind must be one of {UNIT_KINDS}")
    prop = await session.get(Property, body.property_id)
    if prop is None or prop.org_id != _org(principal):
        raise HTTPException(404, "building not found")
    now = datetime.now(UTC)
    unit = Unit(
        org_id=_org(principal),
        created_at=now,
        updated_at=now,
        **{**body.model_dump(), "label": body.label.strip(), "tags": _clean_tags(body.tags)},
    )
    session.add(unit)
    await session.commit()
    return _unit_out(unit, prop, [], None)


@router.patch("/units/{unit_id}")
async def update_unit(
    unit_id: uuid.UUID,
    body: UnitPatch,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    unit = await _owned_unit(session, principal, unit_id)
    changes = body.model_dump(exclude_unset=True)
    if changes.get("kind", unit.kind) not in UNIT_KINDS:
        raise HTTPException(422, f"kind must be one of {UNIT_KINDS}")
    if "tags" in changes:
        changes["tags"] = _clean_tags(changes["tags"] or [])
    for k, v in changes.items():
        if v is not None or k == "size_m2":
            setattr(unit, k, v)
    unit.updated_at = datetime.now(UTC)
    await session.commit()
    prop = await session.get(Property, unit.property_id)
    return _unit_out(unit, prop, (await _photo_refs(session, [unit.id]))[unit.id], await _open_lease(session, unit.id))


@router.delete("/units/{unit_id}", status_code=204)
async def remove_unit(
    unit_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """A unit added by mistake. One that has ever been let keeps its history
    (rent bills point at its leases): take it off the website instead."""
    unit = await _owned_unit(session, principal, unit_id, lock=True)
    if await session.scalar(select(Lease.id).where(Lease.unit_id == unit.id).limit(1)):
        raise HTTPException(409, "this unit has been let before; its history stays. Untick Show on website instead.")
    await session.delete(unit)
    await session.commit()


# --- letting ------------------------------------------------------------


@router.post("/units/{unit_id}/let", status_code=201)
async def let_unit(
    unit_id: uuid.UUID,
    body: LetIn,
    response: Response,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Lets the unit. Asked again while it's let (a retried tap), it answers
    the running lease and bills nothing new."""
    unit = await _owned_unit(session, principal, unit_id, lock=True)
    running = await _open_lease(session, unit.id)
    if running is not None:
        response.status_code = 200
        return _lease_out(running)
    if unit.kind != "rent":
        raise HTTPException(422, "this unit is for sale, not to let")
    prop = await session.get(Property, unit.property_id)
    lease = Lease(
        org_id=unit.org_id,
        unit_id=unit.id,
        tenant_name=body.tenant_name.strip(),
        tenant_phone=body.tenant_phone.strip(),
        tenant_email=body.tenant_email.strip().lower(),
        start_on=body.start_on,
        rent_cents=unit.rent_cents if body.rent_cents is None else body.rent_cents,
        deposit_cents=unit.deposit_cents if body.deposit_cents is None else body.deposit_cents,
        due_day=body.due_day,
        created_at=datetime.now(UTC),
    )
    if lease.rent_cents <= 0:
        raise HTTPException(422, "type the monthly rent")
    session.add(lease)
    unit.status, unit.updated_at = "let", datetime.now(UTC)
    await session.flush()
    await publish_event(
        "properties.lease.started",
        principal.org_id,
        {
            "lease_id": str(lease.id),
            "unit_title": _title(unit, prop),
            "tenant_name": lease.tenant_name,
            "tenant_phone": lease.tenant_phone,
            "tenant_email": lease.tenant_email,
            "start_on": lease.start_on.isoformat(),
            "rent_cents": lease.rent_cents,
            "deposit_cents": lease.deposit_cents,
            "due_day": lease.due_day,
            "currency": body.currency.upper(),
        },
        session=session,
    )
    await session.commit()
    return _lease_out(lease)


@router.get("/leases")
async def list_leases(
    unit_id: uuid.UUID | None = None,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """Leases, newest first: a unit's history, or all of them for Rent."""
    q = select(Lease).where(Lease.org_id == _org(principal))
    if unit_id is not None:
        q = q.where(Lease.unit_id == unit_id)
    return [_lease_out(lease) for lease in (await session.execute(q.order_by(Lease.start_on.desc()))).scalars()]


def _close(lease: Lease, unit: Unit, now: datetime) -> None:
    lease.ended_at = now
    unit.status, unit.updated_at = "vacant", now


@router.post("/leases/{lease_id}/end")
async def end_lease(
    lease_id: uuid.UUID,
    body: EndIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Ends a lease today, or gives notice to a later day (the unit shows
    On notice until then). Either way the rent stops on that day."""
    lease = await session.get(Lease, lease_id, with_for_update=True)
    if lease is None or lease.org_id != _org(principal):
        raise HTTPException(404, "lease not found")
    if lease.ended_at is not None:
        raise HTTPException(409, "this lease has already ended")
    unit = await session.get(Unit, lease.unit_id, with_for_update=True)
    now = datetime.now(UTC)
    tz = await business_tz(principal.org_id)
    today = local_date(now, tz)
    end = body.end_on or today
    # Ending now is always allowed (a let that never started); notice must be after the start.
    if end > today and end < lease.start_on:
        raise HTTPException(422, "the lease can't end before it started")
    if end > today and lease.end_on is not None:
        raise HTTPException(409, f"notice was already given for {lease.end_on:%d %b %Y}")
    lease.end_on = end
    if end <= today:
        _close(lease, unit, now)
        when = None
    else:
        unit.status, unit.updated_at = "notice", now
        when = local_midnight(end, tz)
    await publish_event(
        "properties.lease.ended", principal.org_id, {"lease_id": str(lease.id)}, session=session, deliver_at=when
    )
    await session.commit()
    return _lease_out(lease)


hooks = APIRouter(prefix="/internal/webhooks", tags=["webhooks"])


@hooks.post("/lease-ended", dependencies=[Depends(require_kernel_token)], status_code=204)
async def lease_ended(body: dict, session: AsyncSession = Depends(get_session)):
    """properties.lease.ended, delivered on the day notice runs out: the
    unit is free again. Nothing to do for a lease ended on the spot."""
    org_id = body["org_id"]
    await set_org_context(session, org_id)
    if not await first_delivery(session, body):
        return
    lease = await session.get(Lease, uuid.UUID(body.get("payload", {})["lease_id"]), with_for_update=True)
    if lease is not None and str(lease.org_id) == org_id and lease.ended_at is None:
        _close(lease, await session.get(Unit, lease.unit_id, with_for_update=True), datetime.now(UTC))
    await session.commit()


# --- photos -------------------------------------------------------------


@router.put("/units/{unit_id}/photos", status_code=201)
async def add_photo(
    unit_id: uuid.UUID,
    request: HttpRequest,
    panorama: bool = Query(False, description="A 360 photo"),
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """A photo as the raw image body, added after the unit's others."""
    content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if content_type not in IMAGE_TYPES:
        raise HTTPException(415, "send a WebP, JPEG or PNG image")
    data = await request.body()
    if not data:
        raise HTTPException(422, "the photo is empty")
    if len(data) > (MAX_360_BYTES if panorama else MAX_PHOTO_BYTES):
        raise HTTPException(413, "the photo is too big; it should be resized before upload")
    unit = await _owned_unit(session, principal, unit_id, lock=True)
    count, last = (
        await session.execute(select(func.count(), func.coalesce(func.max(UnitPhoto.n), 0)).where(UnitPhoto.unit_id == unit.id))
    ).one()
    if count >= MAX_PHOTOS:
        raise HTTPException(409, f"a unit has at most {MAX_PHOTOS} photos; remove one first")
    photo = UnitPhoto(
        unit_id=unit.id, n=last + 1, org_id=unit.org_id, is_360=panorama, content_type=content_type, data=data,
        sha=hashlib.sha256(data).hexdigest()[:16],
    )
    session.add(photo)
    await session.commit()
    return {"n": photo.n, "is_360": photo.is_360, "sha": photo.sha}


@router.get("/units/{unit_id}/photos/{n}")
async def get_photo(
    unit_id: uuid.UUID,
    n: int,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    await _owned_unit(session, principal, unit_id)
    photo = await session.get(UnitPhoto, (unit_id, n))
    if photo is None:
        raise HTTPException(404, "no photo")
    return Response(content=photo.data, media_type=photo.content_type, headers={"Cache-Control": "private, max-age=31536000, immutable"})


@router.delete("/units/{unit_id}/photos/{n}", status_code=204)
async def remove_photo(
    unit_id: uuid.UUID,
    n: int,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    await _owned_unit(session, principal, unit_id)
    photo = await session.get(UnitPhoto, (unit_id, n))
    if photo is not None:
        await session.delete(photo)
        await session.commit()


# --- requests -----------------------------------------------------------


def _request_out(r: Request) -> dict:
    return {
        "id": str(r.id),
        "unit_id": str(r.unit_id) if r.unit_id else None,
        "kind": r.kind,
        "name": r.name,
        "phone": r.phone,
        "email": r.email,
        "wanted_at": r.wanted_at,
        "note": r.note,
        "status": r.status,
        "cost_cents": r.cost_cents,
        "created_at": r.created_at,
    }


async def _new_request(session: AsyncSession, org: uuid.UUID, kind: str, unit: Unit | None, body) -> Request:
    """Saves a request; a viewing is a CRM deal too (in this transaction)."""
    now = datetime.now(UTC)
    req = Request(
        org_id=org,
        unit_id=unit.id if unit else None,
        kind=kind,
        name=body.name.strip(),
        phone=body.phone.strip(),
        email=body.email.strip().lower(),
        wanted_at=body.wanted_at,
        note=body.note.strip(),
        created_at=now,
        updated_at=now,
    )
    session.add(req)
    await session.flush()
    if kind == "viewing":
        prop = await session.get(Property, unit.property_id) if unit else None
        await publish_event(
            "properties.viewing.requested",
            str(org),
            {
                "request_id": str(req.id),
                "unit_title": _title(unit, prop) if unit else "",
                "name": req.name,
                "phone": req.phone,
                "email": req.email,
                "note": req.note,
            },
            session=session,
        )
    return req


@router.get("/requests")
async def list_requests(
    status: list[str] | None = Query(None),
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    query = select(Request).where(Request.org_id == _org(principal))
    if status:
        query = query.where(Request.status.in_(status))
    rows = await session.execute(query.order_by(Request.created_at.desc()))
    return [_request_out(r) for r in rows.scalars()]


@router.post("/requests", status_code=201)
async def add_request(
    body: RequestIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """A viewing or repair someone asked for by phone or in person."""
    if body.kind not in REQUEST_KINDS:
        raise HTTPException(422, f"kind must be one of {REQUEST_KINDS}")
    unit = await _owned_unit(session, principal, body.unit_id) if body.unit_id else None
    req = await _new_request(session, _org(principal), body.kind, unit, body)
    await session.commit()
    return _request_out(req)


@router.patch("/requests/{request_id}")
async def move_request(
    request_id: uuid.UUID,
    body: RequestPatch,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    if body.status is not None and body.status not in REQUEST_STATUSES:
        raise HTTPException(422, f"status must be one of {REQUEST_STATUSES}")
    req = await session.get(Request, request_id)
    if req is None or req.org_id != _org(principal):
        raise HTTPException(404, "request not found")
    if body.status is not None:
        req.status = body.status
    if body.cost_cents is not None:
        if req.kind != "repair":
            raise HTTPException(422, "only a repair has a cost")
        req.cost_cents = body.cost_cents
    req.updated_at = datetime.now(UTC)
    await session.commit()
    return _request_out(req)


# --- landlord statements (agents) ---------------------------------------
#
# Rent collected is Invoicing's (payments on the lease bills), so the Rent
# screen sends what each lease paid in the month; commission, repairs and
# payouts are this app's. One function does the sums for the screen, the
# email and the payout, so the three always agree.

PAYOUT_METHODS = ("bank_transfer", "mpesa", "cash")


class Collected(BaseModel):
    lease_id: uuid.UUID
    cents: int = Field(ge=0)


class StatementsIn(BaseModel):
    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    collected: list[Collected] = Field(default_factory=list, max_length=5000)


class SendIn(StatementsIn):
    landlord_name: str = Field(min_length=1, max_length=120)
    email: str = Field(max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class PayoutIn(StatementsIn):
    landlord_name: str = Field(min_length=1, max_length=120)
    method: str = "bank_transfer"


def _month(text_: str) -> tuple[date, date]:
    first = date(int(text_[:4]), int(text_[5:7]), 1)
    nxt = date(first.year + first.month // 12, first.month % 12 + 1, 1)
    return first, nxt


async def _statements(session: AsyncSession, org: uuid.UUID, body: StatementsIn) -> list[dict]:
    """Per landlord for the month: each unit's rent collected and the
    commission on it, done repairs' costs, and what's owed to them."""
    first, nxt = _month(body.month)
    tz = await business_tz(str(org))
    start, end = local_midnight(first, tz), local_midnight(nxt, tz)
    paid: dict[uuid.UUID, int] = {}
    for c in body.collected:
        paid[c.lease_id] = paid.get(c.lease_id, 0) + c.cents
    rows = (
        await session.execute(
            select(Unit, Property)
            .join(Property, Property.id == Unit.property_id)
            .where(Unit.org_id == org, Unit.landlord_name != "")
            .order_by(Unit.landlord_name, Property.name, Unit.label)
        )
    ).all()
    leases = (await session.execute(select(Lease).where(Lease.org_id == org, Lease.id.in_(paid)))).scalars() if paid else []
    by_unit: dict[uuid.UUID, int] = {}
    for lease in leases:
        by_unit[lease.unit_id] = by_unit.get(lease.unit_id, 0) + paid[lease.id]
    repairs = (
        await session.execute(
            select(Request).where(
                Request.org_id == org, Request.kind == "repair", Request.status == "done", Request.cost_cents > 0,
                Request.updated_at >= start, Request.updated_at < end,
            )
        )
    ).scalars()
    repairs_by_unit: dict[uuid.UUID, list[Request]] = {}
    for r in repairs:
        repairs_by_unit.setdefault(r.unit_id, []).append(r)
    payouts = {
        p.landlord_name: p
        for p in (
            await session.execute(select(LandlordPayout).where(LandlordPayout.org_id == org, LandlordPayout.month == first))
        ).scalars()
    }
    out: dict[str, dict] = {}
    for unit, prop in rows:
        s = out.setdefault(
            unit.landlord_name,
            {"landlord_name": unit.landlord_name, "email": "", "month": body.month, "units": [], "repairs": [],
             "collected_cents": 0, "commission_cents": 0, "repairs_cents": 0},
        )
        s["email"] = s["email"] or unit.landlord_email
        collected = by_unit.get(unit.id, 0)
        commission = (collected * unit.commission_bp + 5_000) // 10_000  # rounded to the nearest cent
        s["units"].append({"unit_id": str(unit.id), "title": _title(unit, prop), "collected_cents": collected,
                           "commission_bp": unit.commission_bp, "commission_cents": commission})
        s["collected_cents"] += collected
        s["commission_cents"] += commission
        for r in repairs_by_unit.get(unit.id, []):
            s["repairs"].append({"title": _title(unit, prop), "note": r.note, "cost_cents": r.cost_cents})
            s["repairs_cents"] += r.cost_cents
    for s in out.values():
        s["owed_cents"] = s["collected_cents"] - s["commission_cents"] - s["repairs_cents"]
        p = payouts.get(s["landlord_name"])
        s["paid"] = {"amount_cents": p.amount_cents, "method": p.method, "paid_at": p.paid_at} if p else None
    return list(out.values())


async def _business(org_id: str) -> tuple[str, str]:
    """The business's name and currency (the kernel's, as Invoicing asks)."""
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


async def _statement(session: AsyncSession, principal: Principal, body: SendIn | PayoutIn) -> dict:
    for s in await _statements(session, _org(principal), body):
        if s["landlord_name"] == body.landlord_name.strip():
            return s
    raise HTTPException(404, "no units name that landlord")


@router.post("/statements")
async def statements(
    body: StatementsIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """Rent > Statements: one per landlord for the month."""
    return await _statements(session, _org(principal), body)


def _statement_html(s: dict, business: str, money) -> str:
    esc = html_escape
    rows = "".join(
        f"<tr><td>{esc(u['title'])}</td><td align='right'>{money(u['collected_cents'])}</td>"
        f"<td align='right'>{money(u['commission_cents'])}</td></tr>"
        for u in s["units"]
    )
    repairs = "".join(
        f"<tr><td>{esc(r['title'])}: {esc(r['note'] or 'repair')}</td><td align='right'>{money(r['cost_cents'])}</td></tr>"
        for r in s["repairs"]
    )
    return (
        f"<p>Dear {esc(s['landlord_name'])},</p><p>Your statement for {s['month']} from {esc(business)}.</p>"
        "<table cellpadding='6' style='border-collapse:collapse'><tr><th align='left'>Unit</th>"
        f"<th align='right'>Rent collected</th><th align='right'>Commission</th></tr>{rows}</table>"
        + (f"<p>Repairs</p><table cellpadding='6'>{repairs}</table>" if repairs else "")
        + f"<p>Rent collected: {money(s['collected_cents'])}<br>Commission: {money(s['commission_cents'])}<br>"
        f"Repairs: {money(s['repairs_cents'])}<br><strong>Owed to you: {money(s['owed_cents'])}</strong></p>"
        + (f"<p>Paid to you: {money(s['paid']['amount_cents'])}.</p>" if s["paid"] else "")
    )


@router.post("/statements/send")
async def send_statement(
    body: SendIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Emails the landlord their statement, the way Invoicing sends
    invoices (the business's Resend)."""
    s = await _statement(session, principal, body)
    try:
        config = await get_integration_config(principal.org_id, "resend")
    except IntegrationConfigUnavailable:
        config = {}
    if not config.get("api_key"):
        raise HTTPException(409, "connect email (Resend) in Integrations to send statements")
    business, currency = await _business(principal.org_id)
    html = _statement_html(s, business, lambda c: f"{currency} {c / 100:,.2f}")
    try:
        await ResendProvider(config).send(body.email.strip(), f"Statement for {body.month} · {business}", html)
    except Exception as exc:  # noqa: BLE001 -- the provider's own message helps the owner fix it
        raise HTTPException(502, f"the email didn't go: {exc}") from exc
    return {"sent_to": body.email.strip()}


@router.post("/payouts", status_code=201)
async def pay_landlord(
    body: PayoutIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """"Mark paid to landlord": records the month's payout (what's owed)
    once; Accounting books the money out."""
    if body.method not in PAYOUT_METHODS:
        raise HTTPException(422, f"method must be one of {PAYOUT_METHODS}")
    s = await _statement(session, principal, body)
    if s["paid"]:
        raise HTTPException(409, "already marked paid for this month")
    if s["owed_cents"] <= 0:
        raise HTTPException(422, "nothing is owed to this landlord for the month")
    payout = LandlordPayout(
        org_id=_org(principal), landlord_name=s["landlord_name"], month=_month(body.month)[0],
        amount_cents=s["owed_cents"], method=body.method, paid_at=datetime.now(UTC),
    )
    session.add(payout)
    await session.flush()
    await publish_event(
        "properties.landlord.paid",
        principal.org_id,
        {"payout_id": str(payout.id), "landlord_name": payout.landlord_name, "month": body.month,
         "amount_cents": payout.amount_cents, "method": payout.method},
        session=session,
    )
    await session.commit()
    return {**s, "paid": {"amount_cents": payout.amount_cents, "method": payout.method, "paid_at": payout.paid_at}}


# --- the website (shop token only) ------------------------------------

shop = APIRouter(prefix="/shop", tags=["shop"])


def shop_only(principal: Principal = Depends(get_current_principal)) -> Principal:
    if principal.via != "shop":
        raise HTTPException(403, "this is the website's listings")
    return principal


async def _listed(session: AsyncSession, principal: Principal, unit_id: uuid.UUID | None = None):
    q = (
        select(Unit, Property)
        .join(Property, Property.id == Unit.property_id)
        .where(Unit.org_id == _org(principal), Unit.status == "vacant", Unit.listed)
    )
    if unit_id is not None:
        q = q.where(Unit.id == unit_id)
    return (await session.execute(q.order_by(Property.name, Unit.label))).all()


@shop.get("/listings")
async def listings(principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)):
    """Vacant units marked "Show on website". The kernel adds the currency
    and serves photos at /public/listings/{id}/photos/{n}."""
    rows = await _listed(session, principal)
    photos = await _photo_refs(session, [u.id for u, _ in rows])
    return [
        {
            "id": str(u.id),
            "title": _title(u, p),
            "kind": u.kind,
            "rent_cents": u.rent_cents,
            "bedrooms": u.bedrooms,
            "bathrooms": u.bathrooms,
            "size_m2": u.size_m2,
            "area": p.area,
            "tags": u.tags,
            "description": u.description,
            "tour_url": u.tour_url,
            "photos": photos[u.id],
        }
        for u, p in rows
    ]


@shop.get("/listings/{unit_id}/photos/{n}")
async def listing_photo(
    unit_id: uuid.UUID, n: int, principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)
):
    if not await _listed(session, principal, unit_id):
        raise HTTPException(404, "no photo")
    photo = await session.get(UnitPhoto, (unit_id, n))
    if photo is None:
        raise HTTPException(404, "no photo")
    return Response(content=photo.data, media_type=photo.content_type)


@shop.post("/viewings", status_code=201)
async def request_viewing(
    body: ViewingIn, principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)
):
    """"Book a viewing" on the website: lands in Requests (and CRM)."""
    if not (body.phone.strip() or body.email.strip()):
        raise HTTPException(422, "leave a phone number or an email so they can reach you")
    rows = await _listed(session, principal, body.unit_id)
    if not rows:
        raise HTTPException(404, "this place isn't on offer any more")
    req = await _new_request(session, _org(principal), "viewing", rows[0][0], body)
    await session.commit()
    return {"id": str(req.id), "status": req.status}


app.include_router(router)
app.include_router(hooks)
app.include_router(shop)
