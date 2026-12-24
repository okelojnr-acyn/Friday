import hashlib
import secrets
import re
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from friday_common import FieldSpec, Principal, ResourceSpec, create_app, get_current_principal, get_org_session, resource
from friday_common.access import Scope, require, require_place
from friday_common.events import publish_event
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import (
    DRIVER_STATUSES,
    FUEL_TYPES,
    PARCEL_STATUSES,
    VEHICLE_KINDS,
    VEHICLE_STATUSES,
    Driver,
    FuelLog,
    Hire,
    HireRequest,
    MaintenanceLog,
    Parcel,
    ParcelEvent,
    ParcelProof,
    Vehicle,
)
from .schemas import (
    DriverCreate,
    DriverOut,
    FuelLogCreate,
    FuelLogOut,
    HireCreate,
    HireOut,
    HireRequestIn,
    HireRequestOut,
    HireReturn,
    MaintenanceLogCreate,
    MaintenanceLogOut,
    ParcelAssign,
    ParcelCreate,
    ParcelEventOut,
    ParcelOut,
    ParcelScan,
    ParcelUpdate,
    VehicleCreate,
    VehicleOut,
    VehicleUpdate,
)

resource(
    ResourceSpec(
        name="vehicle",
        app="fleets",
        label="Vehicle",
        label_plural="Vehicles",
        views=("list", "form"),
        search_fields=("name", "plate_number", "vin"),
        fields=(
            FieldSpec("name", "Name", "text", required=True),
            FieldSpec("kind", "Kind", "select", options=VEHICLE_KINDS),
            FieldSpec("plate_number", "Plate", "text"),
            FieldSpec("make", "Make", "text"),
            FieldSpec("model", "Model", "text"),
            FieldSpec("year", "Year", "number"),
            FieldSpec("vin", "VIN", "text", list_visible=False),
            FieldSpec("fuel_type", "Fuel type", "select", options=FUEL_TYPES),
            FieldSpec("status", "Status", "select", options=VEHICLE_STATUSES, required=True),
            FieldSpec("odometer", "Odometer", "number"),
            FieldSpec("assigned_driver_name", "Assigned driver", "pick", reference="fleets.driver,people:logistics"),
            FieldSpec("location_id", "Store", "location", list_visible=False),
            FieldSpec("created_at", "Added", "datetime", form_visible=False),
        ),
    )
)

resource(
    ResourceSpec(
        name="driver",
        app="fleets",
        label="Driver",
        label_plural="Drivers",
        views=("list", "form"),
        search_fields=("name", "email", "license_number"),
        fields=(
            FieldSpec("name", "Name", "text", required=True),
            FieldSpec("email", "Email", "email"),
            FieldSpec("phone", "Phone", "phone"),
            FieldSpec("license_number", "License #", "text"),
            FieldSpec("license_expires_on", "License expires", "date"),
            FieldSpec("status", "Status", "select", options=DRIVER_STATUSES, required=True),
            FieldSpec("created_at", "Added", "datetime", form_visible=False),
        ),
    )
)

resource(
    ResourceSpec(
        name="maintenance_log",
        app="fleets",
        label="Maintenance Log",
        label_plural="Maintenance Logs",
        views=("list", "form"),
        search_fields=("description", "vendor"),
        fields=(
            FieldSpec("vehicle_id", "Vehicle", "reference", reference="fleets.vehicle", required=True),
            FieldSpec("service_date", "Date", "date", required=True),
            FieldSpec("odometer", "Odometer", "number"),
            FieldSpec("description", "Description", "text", required=True),
            FieldSpec("cost_cents", "Cost", "currency"),
            FieldSpec("vendor", "Vendor", "text"),
        ),
    )
)

resource(
    ResourceSpec(
        name="fuel_log",
        app="fleets",
        label="Fuel Log",
        label_plural="Fuel Logs",
        views=("list", "form"),
        search_fields=(),
        fields=(
            FieldSpec("vehicle_id", "Vehicle", "reference", reference="fleets.vehicle", required=True),
            FieldSpec("fill_date", "Date", "date", required=True),
            FieldSpec("odometer", "Odometer", "number"),
            FieldSpec("quantity", "Quantity", "number", required=True),
            FieldSpec("cost_cents", "Cost", "currency"),
        ),
    )
)

resource(
    ResourceSpec(
        name="parcel",
        app="fleets",
        label="Parcel",
        label_plural="Parcels",
        views=("list", "form"),
        search_fields=("tracking_code", "recipient_name", "recipient_phone", "destination"),
        fields=(
            FieldSpec("tracking_code", "Tracking code", "text", required=True),
            FieldSpec("description", "What it is", "text"),
            FieldSpec("recipient_name", "Recipient", "text"),
            FieldSpec("recipient_phone", "Recipient's phone", "phone"),
            FieldSpec("destination", "Deliver to", "text"),
            FieldSpec("status", "Status", "select", options=PARCEL_STATUSES, form_visible=False),
            FieldSpec("holder_email", "With", "text", form_visible=False),
            FieldSpec("updated_at", "Last scan", "datetime", form_visible=False),
        ),
    )
)

app = create_app("friday-fleets")


def _org(principal: Principal) -> uuid.UUID:
    return uuid.UUID(principal.org_id)


vehicles_router = APIRouter(prefix="/vehicles", tags=["vehicles"])
drivers_router = APIRouter(prefix="/drivers", tags=["drivers"])
maintenance_router = APIRouter(prefix="/maintenance_logs", tags=["maintenance-logs"])
fuel_router = APIRouter(prefix="/fuel_logs", tags=["fuel-logs"])


@vehicles_router.get("", response_model=list[VehicleOut])
async def list_vehicles(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    rows = await session.execute(select(Vehicle).where(Vehicle.org_id == _org(principal)).order_by(Vehicle.name))
    return [v for v in rows.scalars().all() if _sees_vehicle(scope, principal, v)]


@vehicles_router.post("", response_model=VehicleOut, status_code=201)
async def create_vehicle(
    body: VehicleCreate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    # The fleet itself (vehicles, drivers) is a manager's to change.
    if scope.kind not in ("all", "loc"):
        raise HTTPException(403, "only a branch manager, admin or owner changes vehicles and drivers")
    if body.fuel_type not in FUEL_TYPES:
        raise HTTPException(422, f"fuel_type must be one of {FUEL_TYPES}")
    if body.status not in VEHICLE_STATUSES:
        raise HTTPException(422, f"status must be one of {VEHICLE_STATUSES}")
    if body.kind not in VEHICLE_KINDS:
        raise HTTPException(422, f"kind must be one of {VEHICLE_KINDS}")
    if body.location_id is not None:
        require_place(scope, body.location_id, "that store")
    fields = body.model_dump()
    _driver_email(fields)
    now = datetime.now(UTC)
    vehicle = Vehicle(org_id=_org(principal), created_at=now, updated_at=now, **fields)
    session.add(vehicle)
    await session.commit()
    await session.refresh(vehicle)
    return vehicle


_EMAIL_IN = re.compile(r"\(([^()\s]+@[^()\s]+)\)\s*$")


def _driver_email(fields: dict) -> None:
    """Picking a driver from the team stores "Name (email)": that email is
    who the vehicle is assigned to, unless one was given outright."""
    if fields.get("driver_email"):
        fields["driver_email"] = fields["driver_email"].strip().lower()
    elif "assigned_driver_name" in fields:
        m = _EMAIL_IN.search(fields["assigned_driver_name"] or "")
        fields["driver_email"] = m.group(1).lower() if m else ""


def _sees_vehicle(scope: Scope, principal: Principal, v: Vehicle) -> bool:
    """Owners and admins: the whole fleet. A branch manager or team leader:
    their stores' machines and those with no store yet. A driver or hire
    attendant: the one assigned to them, the machines at their place, and
    pool machines with neither a store nor a driver (a one-site business)."""
    if scope.kind == "all" or "*" in scope.locs:
        return True
    at_mine = v.location_id is not None and str(v.location_id) in scope.locs
    if scope.kind in ("loc", "team"):
        return at_mine or v.location_id is None
    mine = bool(v.driver_email) and v.driver_email.lower() == (principal.email or "").lower()
    return mine or at_mine or (v.location_id is None and not v.driver_email)


async def _get_owned_vehicle(
    session: AsyncSession, principal: Principal, vehicle_id: uuid.UUID, scope: Scope | None = None
) -> Vehicle:
    vehicle = await session.get(Vehicle, vehicle_id)
    if vehicle is None or str(vehicle.org_id) != principal.org_id or (scope and not _sees_vehicle(scope, principal, vehicle)):
        raise HTTPException(404, "vehicle not found")
    return vehicle


async def _visible_ids(session: AsyncSession, principal: Principal, scope: Scope) -> list[uuid.UUID] | None:
    """The vehicles this person may see; None means all of them."""
    if scope.kind == "all" or "*" in scope.locs:
        return None
    rows = (await session.execute(select(Vehicle).where(Vehicle.org_id == _org(principal)))).scalars().all()
    return [v.id for v in rows if _sees_vehicle(scope, principal, v)]


@vehicles_router.get("/{vehicle_id}", response_model=VehicleOut)
async def get_vehicle(
    vehicle_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    return await _get_owned_vehicle(session, principal, vehicle_id, scope)


@vehicles_router.patch("/{vehicle_id}", response_model=VehicleOut)
async def update_vehicle(
    vehicle_id: uuid.UUID,
    body: VehicleUpdate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    # The fleet itself (vehicles, drivers) is a manager's to change.
    if scope.kind not in ("all", "loc"):
        raise HTTPException(403, "only a branch manager, admin or owner changes vehicles and drivers")
    vehicle = await _get_owned_vehicle(session, principal, vehicle_id, scope)
    changes = body.model_dump(exclude_unset=True)
    if changes.get("location_id") is not None:
        require_place(scope, changes["location_id"], "that store")
    if "driver_email" in changes or "assigned_driver_name" in changes:
        _driver_email(changes)
    if "fuel_type" in changes and changes["fuel_type"] not in FUEL_TYPES:
        raise HTTPException(422, f"fuel_type must be one of {FUEL_TYPES}")
    if "status" in changes and changes["status"] not in VEHICLE_STATUSES:
        raise HTTPException(422, f"status must be one of {VEHICLE_STATUSES}")
    if "kind" in changes and changes["kind"] not in VEHICLE_KINDS:
        raise HTTPException(422, f"kind must be one of {VEHICLE_KINDS}")
    for field_name, value in changes.items():
        setattr(vehicle, field_name, value)
    vehicle.updated_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(vehicle)
    return vehicle


@drivers_router.get("", response_model=list[DriverOut])
async def list_drivers(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    rows = await session.execute(select(Driver).where(Driver.org_id == _org(principal)).order_by(Driver.name))
    drivers = rows.scalars().all()
    if scope.kind in ("all", "loc", "team") or "*" in scope.locs:
        return drivers
    me = (principal.email or "").lower()
    return [d for d in drivers if d.email and d.email.lower() == me]  # a driver sees their own record


@drivers_router.post("", response_model=DriverOut, status_code=201)
async def create_driver(
    body: DriverCreate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    # The fleet itself (vehicles, drivers) is a manager's to change.
    if scope.kind not in ("all", "loc"):
        raise HTTPException(403, "only a branch manager, admin or owner changes vehicles and drivers")
    if body.status not in DRIVER_STATUSES:
        raise HTTPException(422, f"status must be one of {DRIVER_STATUSES}")
    driver = Driver(org_id=_org(principal), created_at=datetime.now(UTC), **body.model_dump())
    session.add(driver)
    await session.commit()
    await session.refresh(driver)
    return driver


@maintenance_router.get("", response_model=list[MaintenanceLogOut])
async def list_maintenance_logs(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    rows = await session.execute(
        select(MaintenanceLog)
        .where(MaintenanceLog.org_id == _org(principal))
        .order_by(MaintenanceLog.service_date.desc())
    )
    ids = await _visible_ids(session, principal, scope)
    return [r for r in rows.scalars().all() if ids is None or r.vehicle_id in ids]


@maintenance_router.post("", response_model=MaintenanceLogOut, status_code=201)
async def create_maintenance_log(
    body: MaintenanceLogCreate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """Also bumps the vehicle's cached odometer when this log's reading
    is newer than what's on file -- same fast-path-cache-plus-ledger
    shape as apps/inventory's Product.on_hand_qty/StockMove."""
    vehicle = await _get_owned_vehicle(session, principal, body.vehicle_id, scope)
    log = MaintenanceLog(org_id=_org(principal), **body.model_dump())
    session.add(log)
    if body.odometer > vehicle.odometer:
        vehicle.odometer = body.odometer
        vehicle.updated_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(log)
    return log


@fuel_router.get("", response_model=list[FuelLogOut])
async def list_fuel_logs(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    rows = await session.execute(
        select(FuelLog).where(FuelLog.org_id == _org(principal)).order_by(FuelLog.fill_date.desc())
    )
    ids = await _visible_ids(session, principal, scope)
    return [r for r in rows.scalars().all() if ids is None or r.vehicle_id in ids]


@fuel_router.post("", response_model=FuelLogOut, status_code=201)
async def create_fuel_log(
    body: FuelLogCreate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    vehicle = await _get_owned_vehicle(session, principal, body.vehicle_id, scope)
    log = FuelLog(org_id=_org(principal), **body.model_dump())
    session.add(log)
    if body.odometer > vehicle.odometer:
        vehicle.odometer = body.odometer
        vehicle.updated_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(log)
    return log


parcels_router = APIRouter(prefix="/parcels", tags=["parcels"])

# What each scan does to a parcel.
SCAN_STATUS = {"in": "received", "out": "out_for_delivery", "delivered": "delivered", "returned": "returned"}


def _sees(scope: Scope, parcel: Parcel) -> bool:
    """Plan 12.2, deliveries: all; a location's; a team's; or your own
    (the parcels you hold)."""
    if scope.everywhere or parcel.holder_user_id == scope.user_id:
        return True
    if scope.kind == "loc":
        return parcel.location_id is not None and str(parcel.location_id) in scope.locs
    if scope.kind == "team":
        return parcel.holder_user_id in scope.team
    return False


def _event(parcel: Parcel, principal: Principal, status: str, note: str = "") -> ParcelEvent:
    return ParcelEvent(
        org_id=parcel.org_id,
        parcel_id=parcel.id,
        status=status,
        by_user_id=principal.user_id,
        by_email=principal.email,
        note=note.strip(),
        at=datetime.now(UTC),
    )


async def _get_parcel(session: AsyncSession, principal: Principal, scope: Scope, parcel_id: uuid.UUID) -> Parcel:
    parcel = await session.get(Parcel, parcel_id)
    if parcel is None or str(parcel.org_id) != principal.org_id or not _sees(scope, parcel):
        raise HTTPException(404, "parcel not found")
    return parcel


@parcels_router.get("", response_model=list[ParcelOut])
async def list_parcels(
    code: str | None = None,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    query = select(Parcel).where(Parcel.org_id == _org(principal))
    if code:
        query = query.where(Parcel.tracking_code == code.strip())
    rows = await session.execute(query.order_by(Parcel.updated_at.desc()).limit(500))
    return [p for p in rows.scalars().all() if _sees(scope, p)]


@parcels_router.post("", response_model=ParcelOut, status_code=201)
async def create_parcel(
    body: ParcelCreate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """A parcel booked in by hand (the scanner books unknown codes in too)."""
    code = body.tracking_code.strip()
    taken = await session.scalar(select(Parcel).where(Parcel.org_id == _org(principal), Parcel.tracking_code == code))
    if taken is not None:
        raise HTTPException(409, f"parcel {code} is already booked in")
    parcel = _new_parcel(principal, code, **body.model_dump(exclude={"tracking_code"}))
    session.add(parcel)
    await session.flush()
    session.add(_event(parcel, principal, "received", "booked in"))
    await session.commit()
    await session.refresh(parcel)
    return parcel


def _new_parcel(principal: Principal, code: str, **details) -> Parcel:
    now = datetime.now(UTC)
    # Where it came in: the scanner's location, when they work at one.
    locs = [loc for loc in principal.locs if loc != "*"]
    return Parcel(
        org_id=_org(principal),
        tracking_code=code,
        status="received",
        holder_user_id=principal.user_id,
        holder_email=principal.email,
        location_id=uuid.UUID(locs[0]) if len(locs) == 1 else None,
        created_at=now,
        updated_at=now,
        **details,
    )


@parcels_router.get("/{parcel_id}", response_model=ParcelOut)
async def get_parcel(
    parcel_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    return await _get_parcel(session, principal, scope, parcel_id)


@parcels_router.patch("/{parcel_id}", response_model=ParcelOut)
async def update_parcel(
    parcel_id: uuid.UUID,
    body: ParcelUpdate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """The details (recipient, destination); status changes come from scans."""
    parcel = await _get_parcel(session, principal, scope, parcel_id)
    for field, value in body.model_dump(exclude_none=True).items():
        setattr(parcel, field, value.strip())
    parcel.updated_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(parcel)
    return parcel


@parcels_router.get("/{parcel_id}/events", response_model=list[ParcelEventOut])
async def parcel_history(
    parcel_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    parcel = await _get_parcel(session, principal, scope, parcel_id)
    rows = await session.execute(select(ParcelEvent).where(ParcelEvent.parcel_id == parcel.id).order_by(ParcelEvent.at))
    return rows.scalars().all()


PROOF_TYPES = {"image/webp", "image/jpeg", "image/png"}
MAX_PROOF_BYTES = 800 * 1024  # the web shrinks the photo to 1600 px first


@parcels_router.put("/{parcel_id}/proof", response_model=ParcelOut)
async def put_proof(
    parcel_id: uuid.UUID,
    request: Request,
    received_by: str = Query("", max_length=120),
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """Proof of delivery: the photo taken at the door (raw image body) and
    who received it. Only whoever has the parcel, or someone over them,
    like marking it delivered."""
    parcel = await _get_parcel(session, principal, scope, parcel_id)  # 404 unless it's yours or under you
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip()
    if content_type not in PROOF_TYPES:
        raise HTTPException(415, "send a WebP, JPEG or PNG photo")
    data = await request.body()
    if not data:
        raise HTTPException(422, "the photo is empty")
    if len(data) > MAX_PROOF_BYTES:
        raise HTTPException(413, "the photo is over 800 KB; it should be shrunk before upload")
    now = datetime.now(UTC)
    proof = await session.get(ParcelProof, parcel.id)
    if proof is None:
        session.add(ParcelProof(parcel_id=parcel.id, org_id=parcel.org_id, content_type=content_type, data=data, by_email=principal.email, created_at=now))
    else:
        proof.content_type, proof.data, proof.by_email, proof.created_at = content_type, data, principal.email, now
    parcel.proof_sha = hashlib.sha256(data).hexdigest()[:16]
    if received_by.strip():
        parcel.received_by = received_by.strip()
    parcel.updated_at = now
    session.add(_event(parcel, principal, "proof", f"received by {parcel.received_by}" if parcel.received_by else "photo"))
    await session.commit()
    await session.refresh(parcel)
    return parcel


@parcels_router.get("/{parcel_id}/proof")
async def get_proof(
    parcel_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    """The proof photo, to whoever may see the parcel. Fetched with ?v=<proof_sha>."""
    parcel = await _get_parcel(session, principal, scope, parcel_id)
    proof = await session.get(ParcelProof, parcel.id)
    if proof is None:
        raise HTTPException(404, "no proof photo")
    return Response(content=proof.data, media_type=proof.content_type, headers={"Cache-Control": "private, max-age=31536000, immutable"})


@parcels_router.post("/{parcel_id}/assign", response_model=ParcelOut)
async def assign_parcel(
    parcel_id: uuid.UUID,
    body: ParcelAssign,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """A dispatcher hands a parcel to a driver: it's out for delivery with
    them, and they get a notice (Minions, and Guss on Telegram). Only
    someone over drivers (all, a store's or a team's), never a driver
    passing their own parcels on."""
    if not scope.everywhere and scope.kind == "own":
        raise HTTPException(403, "a manager assigns deliveries")
    parcel = await _get_parcel(session, principal, scope, parcel_id)
    if parcel.status == "delivered":
        raise HTTPException(409, f"parcel {parcel.tracking_code} was already delivered")
    parcel.holder_user_id, parcel.holder_email = body.user_id, body.email.strip().lower()
    parcel.status = "out_for_delivery"
    parcel.updated_at = datetime.now(UTC)
    who = body.name.strip() or parcel.holder_email
    session.add(_event(parcel, principal, "assigned", f"to {who}"))
    await publish_event(
        "fleets.parcel.assigned",
        principal.org_id,
        {
            "to_user_ids": [body.user_id],
            "from_name": principal.email,
            "description": " · ".join(x for x in (parcel.tracking_code, parcel.recipient_name, parcel.description) if x),
            "note": parcel.destination,
        },
        session=session,
    )
    await session.commit()
    await session.refresh(parcel)
    return parcel


@parcels_router.post("/scan", response_model=ParcelOut)
async def scan_parcel(
    body: ParcelScan,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """A scanned tracking code (Guss's Parcels button, plan 16.3):
    - in: received here (an unknown code is booked in);
    - out: out for delivery, and now with whoever scanned it;
    - delivered / returned: only by whoever has it, or someone over them.
    Every scan is recorded in the parcel's history."""
    code = body.code.strip()
    parcel = await session.scalar(
        select(Parcel).where(Parcel.org_id == _org(principal), Parcel.tracking_code == code).with_for_update()
    )
    if parcel is None:
        if body.action != "in":
            raise HTTPException(404, f"no parcel {code}; scan it in first")
        parcel = _new_parcel(principal, code)
        session.add(parcel)
        await session.flush()
    else:
        if body.action in ("delivered", "returned") and not _sees(scope, parcel):
            raise HTTPException(403, f"parcel {code} is with {parcel.holder_email or 'someone else'}; they mark it")
        if parcel.status == "delivered" and body.action != "returned":
            raise HTTPException(409, f"parcel {code} was already delivered")
        parcel.status = SCAN_STATUS[body.action]
        if body.action in ("in", "out"):
            # Picking it up makes it yours.
            parcel.holder_user_id, parcel.holder_email = principal.user_id, principal.email
        parcel.updated_at = datetime.now(UTC)
    session.add(_event(parcel, principal, SCAN_STATUS[body.action], body.note))
    await session.commit()
    await session.refresh(parcel)
    return parcel


hires_router = APIRouter(prefix="/hires", tags=["hires"])


async def _lock_vehicle(
    session: AsyncSession, principal: Principal, vehicle_id: uuid.UUID, scope: Scope | None = None
) -> Vehicle:
    """The machine's row, locked for this transaction: two hires of the
    same machine queue here, so the overlap check after it can't miss a
    hire the other one is about to commit."""
    vehicle = await session.scalar(
        select(Vehicle).where(Vehicle.id == vehicle_id, Vehicle.org_id == _org(principal)).with_for_update()
    )
    if vehicle is None or (scope and not _sees_vehicle(scope, principal, vehicle)):
        raise HTTPException(404, "vehicle not found")
    return vehicle


def _overlaps(start: datetime, end: datetime) -> tuple:
    """Hires that hold a machine for part of start..end: out or booked
    then. The whole slot rule, shared by Hire out and the website."""
    return (
        Hire.status.in_(("out", "booked")),
        Hire.out_at < end,
        # One that's out and overdue still has the machine until it's back.
        or_(Hire.due_back_at > start, and_(Hire.status == "out", start <= datetime.now(UTC))),
    )


async def _check_free(
    session: AsyncSession, vehicle: Vehicle, start: datetime, end: datetime, skip: uuid.UUID | None = None
) -> None:
    """Refuses a time the machine is in repair, out or booked."""
    if vehicle.status != "active":
        raise HTTPException(409, f"{vehicle.name} is {'in repair' if vehicle.status == 'maintenance' else 'retired'}")
    query = select(Hire).where(Hire.vehicle_id == vehicle.id, *_overlaps(start, end))
    if skip is not None:
        query = query.where(Hire.id != skip)
    clash = await session.scalar(query.limit(1))
    if clash is not None:
        raise HTTPException(
            409, f"{vehicle.name} is {clash.status} to {clash.customer_name} until {clash.due_back_at.isoformat()}"
        )


async def _locked_hire(
    session: AsyncSession, principal: Principal, hire_id: uuid.UUID, scope: Scope | None = None
) -> tuple[Hire, Vehicle]:
    hire = await session.get(Hire, hire_id)
    if hire is None or str(hire.org_id) != principal.org_id:
        raise HTTPException(404, "hire not found")
    vehicle = await _lock_vehicle(session, principal, hire.vehicle_id, scope)
    # Re-read under the lock: a second tap of Back sees the first one's change.
    await session.refresh(hire, with_for_update=True)
    return hire, vehicle


def _hire_event(hire: Hire) -> dict:
    return {
        "hire_id": str(hire.id),
        "vehicle_id": str(hire.vehicle_id),
        "status": hire.status,
        "customer_name": hire.customer_name,
        "customer_phone": hire.customer_phone,
        "crm_contact_id": str(hire.crm_contact_id) if hire.crm_contact_id else None,
        "product_id": str(hire.product_id) if hire.product_id else None,
        "out_at": hire.out_at.isoformat(),
        "due_back_at": hire.due_back_at.isoformat(),
        "deposit_cents": hire.deposit_cents,
        "sale_ref": hire.sale_ref,
    }


@hires_router.get("", response_model=list[HireOut])
async def list_hires(
    vehicle_id: uuid.UUID | None = None,
    open: bool = False,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    """open=true: what's out or booked (the board). With vehicle_id: that
    machine's history, newest first."""
    query = select(Hire).where(Hire.org_id == _org(principal))
    if vehicle_id is not None:
        query = query.where(Hire.vehicle_id == vehicle_id)
    if open:
        query = query.where(Hire.status.in_(("out", "booked"))).order_by(Hire.out_at)
    else:
        query = query.order_by(Hire.out_at.desc())
    rows = await session.execute(query.limit(500))
    ids = await _visible_ids(session, principal, scope)
    return [h for h in rows.scalars().all() if ids is None or h.vehicle_id in ids]


@hires_router.post("", response_model=HireOut, status_code=201)
async def create_hire(
    body: HireCreate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """Hire out now, or Book ahead when out_at is in the future."""
    if not body.terms_accepted:
        raise HTTPException(422, "the customer must accept the safety terms first")
    now = datetime.now(UTC)
    booked = body.out_at is not None and body.out_at > now + timedelta(minutes=1)
    start = body.out_at if booked else now
    if body.due_back_at <= start:
        raise HTTPException(422, "due back must be after it goes out")
    vehicle = await _lock_vehicle(session, principal, body.vehicle_id, scope)
    request = None
    if body.request_id is not None:
        request = await session.get(HireRequest, body.request_id, with_for_update=True)
        if request is None or request.org_id != _org(principal):
            raise HTTPException(404, "request not found")
        if request.status != "new":
            raise HTTPException(409, f"this request is already {request.status}")
    await _check_free(session, vehicle, start, body.due_back_at)
    hire = Hire(
        org_id=_org(principal),
        **body.model_dump(exclude={"out_at", "request_id"}),
        out_at=start,
        status="booked" if booked else "out",
        meter_out=vehicle.odometer,
        created_at=now,
        updated_at=now,
    )
    session.add(hire)
    await session.flush()
    if request is not None:
        request.status, request.hire_id, request.updated_at = "confirmed", hire.id, now
    await publish_event(f"fleets.hire.{hire.status}", principal.org_id, _hire_event(hire), session=session)
    await session.commit()
    await session.refresh(hire)
    return hire


@hires_router.post("/{hire_id}/out", response_model=HireOut)
async def start_booked_hire(
    hire_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """A booked customer has come: it goes out now, until the booked time."""
    hire, vehicle = await _locked_hire(session, principal, hire_id, scope)
    if hire.status != "booked":
        raise HTTPException(409, f"this hire is {hire.status}, not booked")
    now = datetime.now(UTC)
    if hire.due_back_at <= now:
        raise HTTPException(409, "this booking's time has passed; hire it out again")
    await _check_free(session, vehicle, now, hire.due_back_at, skip=hire.id)
    hire.status, hire.out_at, hire.meter_out, hire.updated_at = "out", now, vehicle.odometer, now
    await publish_event("fleets.hire.out", principal.org_id, _hire_event(hire), session=session)
    await session.commit()
    await session.refresh(hire)
    return hire


@hires_router.post("/{hire_id}/return", response_model=HireOut)
async def return_hire(
    hire_id: uuid.UUID,
    body: HireReturn,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """Back: the meter reading (it moves the machine's odometer or hours
    on) and whether the deposit was given back."""
    hire, vehicle = await _locked_hire(session, principal, hire_id, scope)
    if hire.status != "out":
        raise HTTPException(409, f"this hire is {hire.status}, not out")
    if body.meter_back is not None and body.meter_back < hire.meter_out:
        raise HTTPException(422, f"the reading is lower than when it went out ({hire.meter_out})")
    now = datetime.now(UTC)
    hire.status, hire.returned_at, hire.updated_at = "returned", now, now
    hire.meter_back, hire.deposit_returned = body.meter_back, body.deposit_returned
    if body.note.strip():
        hire.note = f"{hire.note}\n{body.note.strip()}".strip()
    if body.meter_back is not None and body.meter_back > vehicle.odometer:
        vehicle.odometer, vehicle.updated_at = body.meter_back, now
    await publish_event(
        "fleets.hire.returned",
        principal.org_id,
        {**_hire_event(hire), "meter_back": hire.meter_back, "deposit_returned": hire.deposit_returned},
        session=session,
    )
    await session.commit()
    await session.refresh(hire)
    return hire


@hires_router.post("/{hire_id}/cancel", response_model=HireOut)
async def cancel_hire(
    hire_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """A booking that won't happen frees its time."""
    hire, _vehicle = await _locked_hire(session, principal, hire_id, scope)
    if hire.status != "booked":
        raise HTTPException(409, f"this hire is {hire.status}; only a booking can be cancelled")
    hire.status, hire.updated_at = "cancelled", datetime.now(UTC)
    await session.commit()
    await session.refresh(hire)
    return hire


# --- hire requests from the website ------------------------------------

requests_router = APIRouter(prefix="/hire_requests", tags=["hire-requests"])


@requests_router.get("", response_model=list[HireRequestOut])
async def list_hire_requests(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.read")),
    session: AsyncSession = Depends(get_org_session),
):
    """New requests, soonest first (the board's Requests line)."""
    rows = await session.execute(
        select(HireRequest)
        .where(HireRequest.org_id == _org(principal), HireRequest.status == "new")
        .order_by(HireRequest.from_at)
        .limit(200)
    )
    return rows.scalars().all()


@requests_router.post("/{request_id}/decline", response_model=HireRequestOut)
async def decline_hire_request(
    request_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("deliveries.write")),
    session: AsyncSession = Depends(get_org_session),
):
    request = await session.get(HireRequest, request_id, with_for_update=True)
    if request is None or request.org_id != _org(principal):
        raise HTTPException(404, "request not found")
    if request.status != "new":
        raise HTTPException(409, f"this request is already {request.status}")
    request.status, request.updated_at = "declined", datetime.now(UTC)
    await session.commit()
    await session.refresh(request)
    return request


# --- the website (shop token only) ------------------------------------

shop = APIRouter(prefix="/shop", tags=["shop"])

KIND_LABELS = {k: k.capitalize() for k in VEHICLE_KINDS} | {"jetski": "Jet ski"}
# The longest stretch a website may ask about or for.
MAX_SPAN = timedelta(days=31)


def shop_only(principal: Principal = Depends(get_current_principal)) -> Principal:
    if principal.via != "shop":
        raise HTTPException(403, "this is the website's hire desk")
    return principal


def _span(start: datetime, end: datetime) -> None:
    if start.tzinfo is None or end.tzinfo is None:
        raise HTTPException(422, "give times with their zone, like 2026-12-01T10:00:00+03:00")
    if end <= start:
        raise HTTPException(422, "the end must be after the start")
    if end - start > MAX_SPAN:
        raise HTTPException(422, "ask for at most 31 days at a time")


@shop.get("/rentals")
async def rentals(principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)):
    """The kinds of machine the business hires out (active, not in repair),
    with how many. Packages come from Inventory (the kernel adds them)."""
    rows = await session.execute(
        select(Vehicle.kind, func.count())
        .where(Vehicle.org_id == _org(principal), Vehicle.status == "active")
        .group_by(Vehicle.kind)
        .order_by(Vehicle.kind)
    )
    return [{"kind": k, "label": KIND_LABELS.get(k, k), "count": n} for k, n in rows]


async def _free(session: AsyncSession, org: uuid.UUID, kind: str, start: datetime, end: datetime) -> int:
    busy = select(Hire.vehicle_id).where(Hire.org_id == org, *_overlaps(start, end))
    return await session.scalar(
        select(func.count()).where(
            Vehicle.org_id == org, Vehicle.kind == kind, Vehicle.status == "active", Vehicle.id.not_in(busy)
        )
    )


@shop.get("/rentals/availability")
async def availability(
    kind: str = Query(max_length=16),
    start: datetime = Query(alias="from"),
    end: datetime = Query(alias="to"),
    principal: Principal = Depends(shop_only),
    session: AsyncSession = Depends(get_org_session),
):
    """How many machines of a kind are free for the whole time: not out,
    booked or in repair then (the same rule as Hire out)."""
    _span(start, end)
    return {"free": await _free(session, _org(principal), kind, start, end)}


@shop.post("/hire-requests", status_code=201)
async def request_hire(
    body: HireRequestIn, principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)
):
    """Book on the website: a request on the board (and a CRM deal).
    Nothing is held until staff Confirm it."""
    _span(body.from_, body.to)
    if not body.terms_accepted:
        raise HTTPException(422, "accept the safety terms first")
    if not (body.phone.strip() or body.email.strip()):
        raise HTTPException(422, "leave a phone number or an email so they can reach you")
    now = datetime.now(UTC)
    if body.from_ < now - timedelta(minutes=5):
        raise HTTPException(422, "that time has passed")
    org = _org(principal)
    total = await session.scalar(
        select(func.count()).where(Vehicle.org_id == org, Vehicle.kind == body.kind, Vehicle.status == "active")
    )
    if not total:
        raise HTTPException(404, "that isn't for hire here")
    request = HireRequest(
        org_id=org,
        number="H" + secrets.token_hex(4).upper(),
        kind=body.kind,
        product_id=body.package_id,
        from_at=body.from_,
        to_at=body.to,
        people=body.people,
        name=body.name.strip(),
        phone=body.phone.strip(),
        email=body.email.strip().lower(),
        note=body.note.strip(),
        terms_accepted=True,
        created_at=now,
        updated_at=now,
    )
    session.add(request)
    await session.flush()
    await publish_event(
        "fleets.hire.requested",
        principal.org_id,
        {
            "request_id": str(request.id),
            "number": request.number,
            "what": f"{KIND_LABELS.get(body.kind, body.kind)}, {body.from_.isoformat()} to {body.to.isoformat()}",
            "name": request.name,
            "phone": request.phone,
            "email": request.email,
            "note": request.note,
        },
        session=session,
    )
    await session.commit()
    return {"id": str(request.id), "number": request.number}


app.include_router(parcels_router)
app.include_router(requests_router)
app.include_router(shop)
app.include_router(vehicles_router)
app.include_router(drivers_router)
app.include_router(maintenance_router)
app.include_router(fuel_router)
app.include_router(hires_router)
