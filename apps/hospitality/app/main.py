"""Hospitality: restaurants, bars and places to stay (docs/HOSPITALITY-PLAN.md).
Screens in the trade's words: Tables, Kitchen, Menu, Rooms.

This app owns what a shop till doesn't have: tables and the bills kept
open on them, kitchen and bar tickets, the menu with each dish's recipe,
rooms and bookings, and bills charged to a guest's room. Everything else
is the other apps', reached by events only:
- paying a bill happens at the till (Invoicing's POS): the web loads the
  bill into the till with a bill_ref; the sale's cash, M-Pesa, split
  payment, receipt, shift and eTIMS are the till's. Invoicing then
  publishes invoicing.bill.paid and this app closes the bill;
- a dish's ingredients leave Inventory when its bill is paid or charged
  to a room: hospitality.ingredients.used has the till sale's shape, so
  Inventory takes the stock and Accounting books its cost with the same
  webhooks a till sale uses (one stock ledger, as Odoo's kit recipes);
- a stay asked for on the website publishes hospitality.stay.requested:
  CRM opens a deal.

/shop/* answers the kernel's shop token: the menu and rooms marked "Show
on website", which rooms are free, and stay requests from the site.
"""

import hashlib
import hmac
import secrets
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Literal
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi import Request as HttpRequest
from friday_common import (
    Principal,
    create_app,
    first_delivery,
    get_current_principal,
    get_org_session,
    get_session,
    publish_event,
    require_kernel_token,
    set_org_context,
)
from friday_common.access import Scope, require
from friday_common.clock import business_currency, business_tz, local_date
from pydantic import BaseModel, Field
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from .models import (
    HOLDING,
    HOUSEKEEPING,
    STATIONS,
    Booking,
    DiningTable,
    MenuItem,
    Order,
    OrderLine,
    Photo,
    Room,
)

app = create_app("friday-hospitality")

READ, WRITE = "hospitality.read", "hospitality.write"
MAX_NIGHTS = 365


def _org(principal: Principal) -> uuid.UUID:
    return uuid.UUID(principal.org_id)


def _now() -> datetime:
    return datetime.now(UTC)


async def _owned(session: AsyncSession, model, principal: Principal, id_: uuid.UUID, what: str, lock: bool = False):
    row = await session.get(model, id_, with_for_update=lock)
    if row is None or row.org_id != _org(principal):
        raise HTTPException(404, f"{what} not found")
    return row


router = APIRouter(tags=["hospitality"])


# --- tables -------------------------------------------------------------


class TableIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    area: str = Field(default="", max_length=60)
    seats: int = Field(default=4, ge=1, le=100)
    # The selling point it belongs to (Restaurant, Bar, Pool): its prices.
    outlet: str = Field(default="", max_length=60)


def _table_out(t: DiningTable) -> dict:
    return {"id": str(t.id), "name": t.name, "area": t.area, "seats": t.seats, "outlet": t.outlet}


@router.get("/tables")
async def list_tables(
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    rows = await session.execute(
        select(DiningTable).where(DiningTable.org_id == _org(principal)).order_by(DiningTable.area, DiningTable.name)
    )
    return [_table_out(t) for t in rows.scalars()]


@router.post("/tables", status_code=201)
async def add_table(
    body: TableIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    t = DiningTable(org_id=_org(principal), name=body.name.strip(), area=body.area.strip(), seats=body.seats,
                    outlet=body.outlet.strip(), created_at=_now())
    session.add(t)
    await session.commit()
    return _table_out(t)


@router.patch("/tables/{table_id}")
async def update_table(
    table_id: uuid.UUID,
    body: TableIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    t = await _owned(session, DiningTable, principal, table_id, "table")
    t.name, t.area, t.seats, t.outlet = body.name.strip(), body.area.strip(), body.seats, body.outlet.strip()
    await session.commit()
    return _table_out(t)


@router.delete("/tables/{table_id}", status_code=204)
async def remove_table(
    table_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    t = await _owned(session, DiningTable, principal, table_id, "table")
    if await session.scalar(select(Order.id).where(Order.table_id == t.id, Order.status == "open").limit(1)):
        raise HTTPException(409, "this table has an open bill; pay or move it first")
    await session.delete(t)
    await session.commit()


# --- the menu -----------------------------------------------------------


class Ingredient(BaseModel):
    """One Inventory product a serving uses, in its base unit (0.25 kg, 0.025 l for a tot)."""

    product_id: uuid.UUID
    name: str = Field(default="", max_length=120)
    quantity: Decimal = Field(gt=0, le=10_000)
    # What one base unit costs (Inventory's), so Accounting can book the cost.
    unit_cost_cents: int | None = Field(default=None, ge=0)


class Option(BaseModel):
    """A priced add-on: "Extra cheese", +100.00."""

    name: str = Field(min_length=1, max_length=60)
    price_cents: int = Field(default=0, ge=0)


class MenuIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    category: str = Field(default="", max_length=60)
    price_cents: int = Field(ge=0)
    tax_code: str = Field(default="", max_length=4)
    station: str = "kitchen"
    description: str = Field(default="", max_length=1000)
    available: bool = True
    listed: bool = False
    recipe: list[Ingredient] = Field(default_factory=list, max_length=40)
    # A price per outlet ({"Bar": 35000}); null: not sold there. Missing: the price above.
    outlet_prices: dict[str, int | None] = Field(default_factory=dict, max_length=20)
    options: list[Option] = Field(default_factory=list, max_length=20)


def _recipe_json(recipe: list[Ingredient]) -> list[dict]:
    return [
        {"product_id": str(i.product_id), "name": i.name.strip(), "quantity": str(i.quantity), "unit_cost_cents": i.unit_cost_cents}
        for i in recipe
    ]


def _cost(recipe: list[dict]) -> int | None:
    """A serving's cost from its ingredients; None when one has no cost."""
    if not recipe or any(i.get("unit_cost_cents") is None for i in recipe):
        return None
    return round(sum(Decimal(i["quantity"]) * i["unit_cost_cents"] for i in recipe))


def _price(m: MenuItem, outlet: str) -> int | None:
    """The dish's price at an outlet; None when it isn't sold there."""
    return m.outlet_prices[outlet] if outlet in (m.outlet_prices or {}) else m.price_cents


def _menu_out(m: MenuItem, photos: list | None = None) -> dict:
    return {
        "id": str(m.id),
        "name": m.name,
        "category": m.category,
        "price_cents": m.price_cents,
        "tax_code": m.tax_code,
        "station": m.station,
        "description": m.description,
        "available": m.available,
        "listed": m.listed,
        "recipe": m.recipe,
        "cost_cents": _cost(m.recipe),
        "outlet_prices": m.outlet_prices or {},
        "options": m.options or [],
        "photos": photos or [],
    }


def _menu_fields(body: MenuIn) -> dict:
    if body.station not in STATIONS:
        raise HTTPException(422, f"station must be one of {STATIONS}")
    prices = {k.strip()[:60]: v for k, v in body.outlet_prices.items() if k.strip()}
    if any(v is not None and v < 0 for v in prices.values()):
        raise HTTPException(422, "an outlet's price can't be below zero")
    return {
        **body.model_dump(exclude={"recipe", "outlet_prices", "options"}),
        "outlet_prices": prices,
        "options": [{"name": o.name.strip(), "price_cents": o.price_cents} for o in body.options],
        "name": body.name.strip(),
        "category": body.category.strip(),
        "tax_code": body.tax_code.strip().upper(),
        "recipe": _recipe_json(body.recipe),
    }


@router.get("/menu")
async def list_menu(
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    q = select(MenuItem).where(MenuItem.org_id == _org(principal)).order_by(MenuItem.category, MenuItem.name)
    items = list((await session.execute(q)).scalars())
    photos = await _photo_refs(session, "dish", [m.id for m in items])
    return [_menu_out(m, photos[m.id]) for m in items]


@router.post("/menu", status_code=201)
async def add_menu_item(
    body: MenuIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    m = MenuItem(org_id=_org(principal), created_at=_now(), updated_at=_now(), **_menu_fields(body))
    session.add(m)
    await session.commit()
    return _menu_out(m)


@router.put("/menu/{item_id}")
async def update_menu_item(
    item_id: uuid.UUID,
    body: MenuIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    m = await _owned(session, MenuItem, principal, item_id, "dish")
    for k, v in _menu_fields(body).items():
        setattr(m, k, v)
    m.updated_at = _now()
    await session.commit()
    return _menu_out(m, (await _photo_refs(session, "dish", [m.id]))[m.id])


@router.delete("/menu/{item_id}", status_code=204)
async def remove_menu_item(
    item_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Old bills keep their lines (name, price and recipe are copied onto them)."""
    m = await _owned(session, MenuItem, principal, item_id, "dish")
    await _drop_photos(session, "dish", m.id)
    await session.delete(m)
    await session.commit()


# --- bills (orders) -------------------------------------------------------


class OrderIn(BaseModel):
    kind: str = "table"
    table_id: uuid.UUID | None = None
    guests: int = Field(default=1, ge=1, le=500)
    label: str = Field(default="", max_length=60)
    service_bp: int = Field(default=0, ge=0, le=3000)
    # A takeaway's outlet (a table's comes from the table).
    outlet: str = Field(default="", max_length=60)


class OrderPatch(BaseModel):
    table_id: uuid.UUID | None = None
    guests: int | None = Field(default=None, ge=1, le=500)
    label: str | None = Field(default=None, max_length=60)
    service_bp: int | None = Field(default=None, ge=0, le=3000)


class LineIn(BaseModel):
    menu_item_id: uuid.UUID
    quantity: int = Field(default=1, ge=1, le=999)
    note: str = Field(default="", max_length=200)
    # The add-ons chosen, by name.
    options: list[str] = Field(default_factory=list, max_length=10)


class QuantityIn(BaseModel):
    quantity: int = Field(ge=1, le=999)


class SplitIn(BaseModel):
    line_ids: list[uuid.UUID] = Field(min_length=1, max_length=200)


class VoidIn(BaseModel):
    reason: str = Field(default="", max_length=200)


class ChargeIn(BaseModel):
    booking_id: uuid.UUID


def _live(lines: list[OrderLine]) -> list[OrderLine]:
    return [ln for ln in lines if ln.voided_at is None]


def _service_cents(o: Order, subtotal: int) -> int:
    return (subtotal * o.service_bp + 5_000) // 10_000


def _totals(o: Order, lines: list[OrderLine]) -> tuple[int, int]:
    sub = sum(ln.price_cents * ln.quantity for ln in _live(lines))
    return sub, _service_cents(o, sub)


def _line_out(ln: OrderLine) -> dict:
    return {
        "id": str(ln.id),
        "menu_item_id": str(ln.menu_item_id) if ln.menu_item_id else None,
        "name": ln.name,
        "quantity": ln.quantity,
        "price_cents": ln.price_cents,
        "tax_code": ln.tax_code,
        "station": ln.station,
        "note": ln.note,
        "options": ln.options or [],
        "sent_at": ln.sent_at,
        "ready_at": ln.ready_at,
        "served_at": ln.served_at,
        "voided_at": ln.voided_at,
        "void_reason": ln.void_reason,
    }


def _order_out(o: Order, lines: list[OrderLine], table: DiningTable | None = None) -> dict:
    sub, service = _totals(o, lines)
    return {
        "id": str(o.id),
        "kind": o.kind,
        "table_id": str(o.table_id) if o.table_id else None,
        "table_name": table.name if table else "",
        "guests": o.guests,
        "label": o.label,
        "outlet": o.outlet,
        "status": o.status,
        "service_bp": o.service_bp,
        "booking_id": str(o.booking_id) if o.booking_id else None,
        "invoice_number": o.invoice_number,
        "void_reason": o.void_reason,
        "opened_by": o.opened_by,
        "opened_at": o.opened_at,
        "closed_at": o.closed_at,
        "subtotal_cents": sub,
        "service_cents": service,
        "total_cents": sub + service,
        "lines": [_line_out(ln) for ln in lines],
    }


async def _lines(session: AsyncSession, order_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[OrderLine]]:
    out: dict[uuid.UUID, list[OrderLine]] = {i: [] for i in order_ids}
    if order_ids:
        rows = await session.execute(
            select(OrderLine).where(OrderLine.order_id.in_(order_ids)).order_by(OrderLine.created_at, OrderLine.id)
        )
        for ln in rows.scalars():
            out[ln.order_id].append(ln)
    return out


async def _full(session: AsyncSession, o: Order) -> dict:
    table = await session.get(DiningTable, o.table_id) if o.table_id else None
    return _order_out(o, (await _lines(session, [o.id]))[o.id], table)


async def _open_order(session: AsyncSession, principal: Principal, order_id: uuid.UUID) -> Order:
    o = await _owned(session, Order, principal, order_id, "bill", lock=True)
    if o.status != "open":
        raise HTTPException(409, f"this bill is {o.status} already")
    return o


@router.get("/orders")
async def list_orders(
    status: str = Query("open"),
    booking_id: uuid.UUID | None = None,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """Open bills by default (the Tables screen); a guest's room charges with booking_id."""
    q = select(Order).where(Order.org_id == _org(principal))
    if booking_id is not None:
        q = q.where(Order.booking_id == booking_id)
    else:
        q = q.where(Order.status == status)
        if status != "open":
            q = q.where(Order.opened_at >= _now() - timedelta(days=2))
    orders = list((await session.execute(q.order_by(Order.opened_at))).scalars())
    lines = await _lines(session, [o.id for o in orders])
    tables = {
        t.id: t for t in (await session.execute(select(DiningTable).where(DiningTable.org_id == _org(principal)))).scalars()
    }
    return [_order_out(o, lines[o.id], tables.get(o.table_id)) for o in orders]


@router.post("/orders", status_code=201)
async def open_order(
    body: OrderIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    if body.kind not in ("table", "takeaway"):
        raise HTTPException(422, "kind must be table or takeaway")
    outlet = body.outlet.strip()
    if body.kind == "table":
        if body.table_id is None:
            raise HTTPException(422, "pick a table")
        outlet = (await _owned(session, DiningTable, principal, body.table_id, "table")).outlet
    o = Order(
        outlet=outlet,
        org_id=_org(principal),
        kind=body.kind,
        table_id=body.table_id if body.kind == "table" else None,
        guests=body.guests,
        label=body.label.strip(),
        service_bp=body.service_bp,
        opened_by=principal.email,
        opened_at=_now(),
    )
    session.add(o)
    await session.commit()
    return await _full(session, o)


@router.get("/orders/{order_id}")
async def get_order(
    order_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    return await _full(session, await _owned(session, Order, principal, order_id, "bill"))


@router.patch("/orders/{order_id}")
async def update_order(
    order_id: uuid.UUID,
    body: OrderPatch,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Move to another table, change the guests, the name or the service charge."""
    o = await _open_order(session, principal, order_id)
    changes = body.model_dump(exclude_unset=True)
    if changes.get("table_id") is not None:
        # Prices already on the bill stay; new dishes take the new outlet's.
        o.outlet = (await _owned(session, DiningTable, principal, changes["table_id"], "table")).outlet
        o.kind = "table"
    for k, v in changes.items():
        if v is not None:
            setattr(o, k, v.strip() if isinstance(v, str) else v)
    await session.commit()
    return await _full(session, o)


@router.post("/orders/{order_id}/lines", status_code=201)
async def add_line(
    order_id: uuid.UUID,
    body: LineIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """A dish on the bill at today's menu price. It reaches the kitchen on Send."""
    o = await _open_order(session, principal, order_id)
    m = await _owned(session, MenuItem, principal, body.menu_item_id, "dish")
    session.add(_new_line(o, m, body.quantity, body.options, body.note))
    await session.commit()
    return await _full(session, o)


def _new_line(o: Order, m: MenuItem, quantity: int, options: list[str], note: str) -> OrderLine:
    """A dish on a bill at today's menu price, with add-ons from the dish's
    own list. The one pricing path for waiters and the website."""
    if not m.available:
        raise HTTPException(409, f"{m.name} is off the menu right now")
    price = _price(m, o.outlet)
    if price is None:
        raise HTTPException(409, f"{m.name} isn't sold at the {o.outlet}")
    offered = {x["name"]: x["price_cents"] for x in (m.options or [])}
    chosen = list(dict.fromkeys(n.strip() for n in options if n.strip()))
    unknown = [n for n in chosen if n not in offered]
    if unknown:
        raise HTTPException(422, f"{m.name} has no add-on called {unknown[0]}")
    return OrderLine(
        org_id=o.org_id, order_id=o.id, menu_item_id=m.id, quantity=quantity,
        name=m.name + (f" + {', '.join(chosen)}" if chosen else ""),
        price_cents=price + sum(offered[n] for n in chosen), tax_code=m.tax_code, station=m.station,
        note=note.strip(), options=[{"name": n, "price_cents": offered[n]} for n in chosen],
        # shortcut: an add-on takes no stock of its own; give add-ons recipes when a business counts cheese.
        recipe=m.recipe, created_at=_now(),
        # Nothing to cook: it's "sent" and ready as it's rung up.
        **({"sent_at": _now(), "ready_at": _now()} if m.station == "none" else {}),
    )


@router.delete("/orders/{order_id}/lines/{line_id}")
async def remove_line(
    order_id: uuid.UUID,
    line_id: uuid.UUID,
    reason: str = Query("", max_length=200),
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Not sent yet: gone. Sent to the kitchen: voided with a reason, and kept
    on the bill crossed out (the kitchen may have cooked it)."""
    o = await _open_order(session, principal, order_id)
    ln = await session.get(OrderLine, line_id)
    if ln is None or ln.order_id != o.id:
        raise HTTPException(404, "line not found")
    if ln.sent_at is None or ln.station == "none":
        await session.delete(ln)
    else:
        reason = reason.strip()
        if not reason:
            raise HTTPException(422, "it's gone to the kitchen; say why it's taken off")
        ln.voided_at, ln.void_reason = _now(), reason
    await session.commit()
    return await _full(session, o)


@router.patch("/orders/{order_id}/lines/{line_id}")
async def change_quantity(
    order_id: uuid.UUID,
    line_id: uuid.UUID,
    body: QuantityIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """More or fewer of a dish not yet sent to the kitchen (a sent one is
    taken off with a reason and rung up again)."""
    o = await _open_order(session, principal, order_id)
    ln = await session.get(OrderLine, line_id)
    if ln is None or ln.order_id != o.id or ln.voided_at is not None:
        raise HTTPException(404, "line not found")
    if ln.sent_at is not None and ln.station != "none":
        raise HTTPException(409, "it's gone to the kitchen; add another or take it off with a reason")
    ln.quantity = body.quantity
    await session.commit()
    return await _full(session, o)


@router.post("/orders/{order_id}/split", status_code=201)
async def split_order(
    order_id: uuid.UUID,
    body: SplitIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Moves some of a bill's dishes onto a new bill at the same table, so
    each person pays (and gets a receipt) for their own."""
    o = await _open_order(session, principal, order_id)
    live = _live((await _lines(session, [o.id]))[o.id])
    wanted = set(body.line_ids)
    moving = [ln for ln in live if ln.id in wanted]
    if len(moving) != len(wanted):
        raise HTTPException(422, "pick dishes that are on this bill")
    if len(moving) == len(live):
        raise HTTPException(422, "leave at least one dish on this bill")
    label = f"{o.label or 'Takeaway'} (split)" if o.kind == "takeaway" else o.label
    new = Order(
        org_id=o.org_id, kind=o.kind, table_id=o.table_id, outlet=o.outlet, guests=1, service_bp=o.service_bp,
        label=label, opened_by=principal.email, opened_at=_now(),
    )
    session.add(new)
    await session.flush()
    for ln in moving:
        ln.order_id = new.id
    await session.commit()
    return await _full(session, new)


@router.post("/orders/{order_id}/send")
async def send_to_kitchen(
    order_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Sends what's new on the bill to the kitchen and bar screens, and
    answers the ticket (the new lines) for a ticket printer."""
    o = await _open_order(session, principal, order_id)
    now = _now()
    new = [ln for ln in _live((await _lines(session, [o.id]))[o.id]) if ln.sent_at is None]
    if not new:
        raise HTTPException(409, "nothing new to send")
    for ln in new:
        ln.sent_at = now
    await session.commit()
    full = await _full(session, o)
    return {**full, "ticket": [_line_out(ln) for ln in new]}


def _bill_lines(o: Order, lines: list[OrderLine]) -> list[dict]:
    """The bill as till lines: dishes, then the service charge."""
    out = [
        {"description": ln.name + (f" ({ln.note})" if ln.note else ""), "quantity": ln.quantity,
         "unit_price_cents": ln.price_cents, "tax_code": ln.tax_code}
        for ln in _live(lines)
    ]
    _, service = _totals(o, lines)
    if service:
        out.append({"description": f"Service charge {o.service_bp / 100:g}%", "quantity": 1, "unit_price_cents": service, "tax_code": ""})
    return out


@router.get("/orders/{order_id}/bill")
async def order_bill(
    order_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """What the till loads for "Take payment". The till sends bill_ref back
    with the sale; Invoicing's invoicing.bill.paid closes the bill here."""
    o = await _owned(session, Order, principal, order_id, "bill")
    if o.status != "open":
        raise HTTPException(409, f"this bill is {o.status} already")
    lines = (await _lines(session, [o.id]))[o.id]
    if not _live(lines):
        raise HTTPException(409, "the bill is empty")
    table = await session.get(DiningTable, o.table_id) if o.table_id else None
    return {
        "bill_ref": f"hospitality:order:{o.id}",
        "title": f"Table {table.name}" if table else (o.label or "Takeaway"),
        "lines": _bill_lines(o, lines),
    }


@router.post("/orders/{order_id}/void")
async def void_order(
    order_id: uuid.UUID,
    body: VoidIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Closes a bill nobody pays (opened by mistake, a walk-out). Once
    something went to the kitchen it needs a reason."""
    o = await _open_order(session, principal, order_id)
    sent = any(ln.sent_at for ln in _live((await _lines(session, [o.id]))[o.id]))
    if sent and not body.reason.strip():
        raise HTTPException(422, "food went to the kitchen; say why the bill is voided")
    o.status, o.void_reason, o.closed_at = "void", body.reason.strip(), _now()
    await session.commit()
    return await _full(session, o)


async def _use_ingredients(session: AsyncSession, org_id: str, reference: str, lines: list[OrderLine], location_id) -> None:
    """hospitality.ingredients.used in a till sale's shape: Inventory takes
    the stock (from the till's store) and Accounting books the cost."""
    used = [
        {
            "product_id": i["product_id"],
            "quantity": float(Decimal(i["quantity"]) * ln.quantity),
            "unit_cost_cents": i.get("unit_cost_cents"),
            # Recipes are in base units: Inventory must not apply a sales unit.
            "uom_factor": 1.0,
        }
        for ln in _live(lines)
        for i in (ln.recipe or [])
    ]
    if used:
        await publish_event(
            "hospitality.ingredients.used",
            org_id,
            {"invoice_number": reference, "location_id": location_id, "lines": used},
            session=session,
        )


@router.post("/orders/{order_id}/charge")
async def charge_to_room(
    order_id: uuid.UUID,
    body: ChargeIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """"Charge to room": the bill joins the guest's stay and is paid at
    check-out with the room. Only a guest who is in the house."""
    o = await _open_order(session, principal, order_id)
    b = await _owned(session, Booking, principal, body.booking_id, "booking", lock=True)
    if b.status != "in_house":
        raise HTTPException(409, "only a guest who has checked in can charge to the room")
    lines = (await _lines(session, [o.id]))[o.id]
    if not _live(lines):
        raise HTTPException(409, "the bill is empty")
    o.status, o.booking_id, o.closed_at = "charged", b.id, _now()
    await _use_ingredients(session, principal.org_id, f"ROOM-{str(o.id)[:8].upper()}", lines, None)
    await session.commit()
    return await _full(session, o)


# --- photos of dishes and rooms ----------------------------------------------

IMAGE_TYPES = {"image/webp", "image/jpeg", "image/png"}
MAX_PHOTO_BYTES = 800 * 1024  # the web shrinks a photo to 1600 px first
MAX_PHOTOS = 6
OWNERS = {"menu": ("dish", MenuItem, "dish"), "rooms": ("room", Room, "room")}


async def _photo_refs(session: AsyncSession, kind: str, ids: list[uuid.UUID]) -> dict[uuid.UUID, list[dict]]:
    """Each dish's or room's photos, without their bytes: {n, sha}."""
    out: dict[uuid.UUID, list[dict]] = {i: [] for i in ids}
    if ids:
        rows = await session.execute(
            select(Photo.owner_id, Photo.n, Photo.sha)
            .where(Photo.owner_kind == kind, Photo.owner_id.in_(ids))
            .order_by(Photo.owner_id, Photo.n)
        )
        for owner, n, sha in rows:
            out[owner].append({"n": n, "sha": sha})
    return out


async def _drop_photos(session: AsyncSession, kind: str, owner_id: uuid.UUID) -> None:
    for ph in (await session.execute(select(Photo).where(Photo.owner_kind == kind, Photo.owner_id == owner_id))).scalars():
        await session.delete(ph)


async def _photo_owner(session: AsyncSession, principal: Principal, what: str, owner_id: uuid.UUID, lock: bool = False):
    if what not in OWNERS:
        raise HTTPException(404, "no such thing")
    kind, model, label = OWNERS[what]
    return kind, await _owned(session, model, principal, owner_id, label, lock=lock)


@router.put("/{what}/{owner_id}/photos", status_code=201)
async def add_photo(
    what: str,
    owner_id: uuid.UUID,
    request: HttpRequest,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """A dish's or room's photo as the raw image body (/menu/{id}/photos, /rooms/{id}/photos)."""
    content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if content_type not in IMAGE_TYPES:
        raise HTTPException(415, "send a WebP, JPEG or PNG image")
    data = await request.body()
    if not data:
        raise HTTPException(422, "the photo is empty")
    if len(data) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "the photo is too big; it should be resized before upload")
    kind, owner = await _photo_owner(session, principal, what, owner_id, lock=True)
    count, last = (
        await session.execute(
            select(func.count(), func.coalesce(func.max(Photo.n), 0)).where(Photo.owner_kind == kind, Photo.owner_id == owner.id)
        )
    ).one()
    if count >= MAX_PHOTOS:
        raise HTTPException(409, f"at most {MAX_PHOTOS} photos; remove one first")
    ph = Photo(owner_kind=kind, owner_id=owner.id, n=last + 1, org_id=owner.org_id, content_type=content_type, data=data,
               sha=hashlib.sha256(data).hexdigest()[:16])
    session.add(ph)
    await session.commit()
    return {"n": ph.n, "sha": ph.sha}


@router.get("/{what}/{owner_id}/photos/{n}")
async def get_photo(
    what: str,
    owner_id: uuid.UUID,
    n: int,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    kind, _ = await _photo_owner(session, principal, what, owner_id)
    ph = await session.get(Photo, (kind, owner_id, n))
    if ph is None:
        raise HTTPException(404, "no photo")
    return Response(content=ph.data, media_type=ph.content_type, headers={"Cache-Control": "private, max-age=31536000, immutable"})


@router.delete("/{what}/{owner_id}/photos/{n}", status_code=204)
async def remove_photo(
    what: str,
    owner_id: uuid.UUID,
    n: int,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    kind, _ = await _photo_owner(session, principal, what, owner_id)
    ph = await session.get(Photo, (kind, owner_id, n))
    if ph is not None:
        await session.delete(ph)
        await session.commit()


# --- the kitchen ------------------------------------------------------------


@router.get("/kitchen")
async def kitchen(
    station: str | None = Query(None),
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """Tickets still to make, oldest first, one per bill and send."""
    q = select(OrderLine, Order).join(Order, Order.id == OrderLine.order_id).where(
        OrderLine.org_id == _org(principal),
        OrderLine.sent_at.is_not(None),
        OrderLine.ready_at.is_(None),
        OrderLine.voided_at.is_(None),
        Order.status.in_(("open", "paid", "charged")),
    )
    if station:
        q = q.where(OrderLine.station == station)
    rows = (await session.execute(q.order_by(OrderLine.sent_at, OrderLine.created_at))).all()
    tables = {
        t.id: t.name
        for t in (await session.execute(select(DiningTable).where(DiningTable.org_id == _org(principal)))).scalars()
    }
    tickets: dict[tuple, dict] = {}
    for ln, o in rows:
        t = tickets.setdefault(
            (o.id, ln.sent_at),
            {"order_id": str(o.id), "sent_at": ln.sent_at, "where": f"Table {tables[o.table_id]}" if o.table_id in tables
             else (o.label or "Takeaway"), "lines": []},
        )
        t["lines"].append(_line_out(ln))
    return list(tickets.values())


@router.post("/lines/{line_id}/served")
async def line_served(
    line_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """The waiter took it to the table (a ready dish stops showing on the floor)."""
    ln = await _owned(session, OrderLine, principal, line_id, "line")
    if ln.ready_at is None:
        raise HTTPException(409, "it isn't ready yet")
    ln.served_at = ln.served_at or _now()
    await session.commit()
    return _line_out(ln)


@router.post("/lines/{line_id}/ready")
async def line_ready(
    line_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    ln = await _owned(session, OrderLine, principal, line_id, "line")
    if ln.sent_at is None:
        raise HTTPException(409, "it hasn't been sent to the kitchen")
    ln.ready_at = ln.ready_at or _now()
    await session.commit()
    return _line_out(ln)


# --- rooms and bookings ------------------------------------------------------


class RoomIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    room_type: str = Field(default="", max_length=60)
    rate_cents: int = Field(ge=0)
    sleeps: int = Field(default=2, ge=1, le=50)
    description: str = Field(default="", max_length=2000)
    listed: bool = False


class HousekeepingIn(BaseModel):
    housekeeping: str


class BookingIn(BaseModel):
    room_id: uuid.UUID
    guest_name: str = Field(min_length=1, max_length=120)
    phone: str = Field(default="", max_length=30)
    email: str = Field(default="", max_length=200, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")
    guests: int = Field(default=1, ge=1, le=50)
    check_in: date
    check_out: date
    rate_cents: int | None = Field(default=None, ge=0)
    note: str = Field(default="", max_length=1000)


class BookingPatch(BaseModel):
    room_id: uuid.UUID | None = None
    check_in: date | None = None
    check_out: date | None = None
    guests: int | None = Field(default=None, ge=1, le=50)
    rate_cents: int | None = Field(default=None, ge=0)
    note: str | None = Field(default=None, max_length=1000)
    # booked (confirm a website request) or cancelled.
    status: str | None = None


def _room_out(r: Room, photos: list | None = None) -> dict:
    return {
        "id": str(r.id), "name": r.name, "room_type": r.room_type, "rate_cents": r.rate_cents, "sleeps": r.sleeps,
        "housekeeping": r.housekeeping, "description": r.description, "listed": r.listed, "photos": photos or [],
    }


def _nights(b: Booking) -> int:
    return (b.check_out - b.check_in).days


def _booking_out(b: Booking, room: Room | None = None) -> dict:
    return {
        "id": str(b.id), "room_id": str(b.room_id), "room_name": room.name if room else "", "guest_name": b.guest_name,
        "phone": b.phone, "email": b.email, "guests": b.guests, "check_in": b.check_in, "check_out": b.check_out,
        "nights": _nights(b), "rate_cents": b.rate_cents, "status": b.status, "source": b.source, "note": b.note,
        "invoice_number": b.invoice_number, "paid_at": b.paid_at,
        "deposit_paid_cents": b.deposit_paid_cents, "deposit_invoice": b.deposit_invoice,
    }


def _check_dates(check_in: date, check_out: date) -> None:
    if check_out <= check_in:
        raise HTTPException(422, "check-out must be after check-in")
    if (check_out - check_in).days > MAX_NIGHTS:
        raise HTTPException(422, f"a stay is at most {MAX_NIGHTS} nights")


async def _clash(session: AsyncSession, room_id: uuid.UUID, check_in: date, check_out: date, skip: uuid.UUID | None = None):
    """A booking holding the room on any of those nights. The caller holds
    the room's row lock, so two bookings can't take the same night."""
    q = select(Booking).where(
        Booking.room_id == room_id, Booking.status.in_(HOLDING), Booking.check_in < check_out, Booking.check_out > check_in
    )
    if skip is not None:
        q = q.where(Booking.id != skip)
    return await session.scalar(q.limit(1))


async def _book(session: AsyncSession, room: Room, body, status: str, source: str) -> Booking:
    _check_dates(body.check_in, body.check_out)
    if body.guests > room.sleeps:
        raise HTTPException(422, f"{room.name} sleeps {room.sleeps}")
    clash = await _clash(session, room.id, body.check_in, body.check_out)
    if clash is not None:
        raise HTTPException(409, f"{room.name} is taken from {clash.check_in:%d %b} to {clash.check_out:%d %b}")
    b = Booking(
        org_id=room.org_id, room_id=room.id, guest_name=body.guest_name.strip(), phone=body.phone.strip(),
        email=body.email.strip().lower(), guests=body.guests, check_in=body.check_in, check_out=body.check_out,
        rate_cents=room.rate_cents if getattr(body, "rate_cents", None) is None else body.rate_cents,
        status=status, source=source, note=body.note.strip(), created_at=_now(), updated_at=_now(),
    )
    session.add(b)
    await session.flush()
    return b


@router.get("/rooms")
async def list_rooms(
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    rooms = list((await session.execute(select(Room).where(Room.org_id == _org(principal)).order_by(Room.name))).scalars())
    photos = await _photo_refs(session, "room", [r.id for r in rooms])
    return [_room_out(r, photos[r.id]) for r in rooms]


@router.post("/rooms", status_code=201)
async def add_room(
    body: RoomIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    r = Room(org_id=_org(principal), created_at=_now(), updated_at=_now(),
             **{**body.model_dump(), "name": body.name.strip(), "room_type": body.room_type.strip()})
    session.add(r)
    await session.commit()
    return _room_out(r)


@router.put("/rooms/{room_id}")
async def update_room(
    room_id: uuid.UUID,
    body: RoomIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    r = await _owned(session, Room, principal, room_id, "room")
    for k, v in {**body.model_dump(), "name": body.name.strip(), "room_type": body.room_type.strip()}.items():
        setattr(r, k, v)
    r.updated_at = _now()
    await session.commit()
    return _room_out(r)


@router.delete("/rooms/{room_id}", status_code=204)
async def remove_room(
    room_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """A room added by mistake. One with bookings keeps them: mark it out of order instead."""
    r = await _owned(session, Room, principal, room_id, "room", lock=True)
    if await session.scalar(select(Booking.id).where(Booking.room_id == r.id).limit(1)):
        raise HTTPException(409, "this room has bookings; mark it out of order instead")
    await _drop_photos(session, "room", r.id)
    await session.delete(r)
    await session.commit()


@router.post("/rooms/{room_id}/housekeeping")
async def set_housekeeping(
    room_id: uuid.UUID,
    body: HousekeepingIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    if body.housekeeping not in HOUSEKEEPING:
        raise HTTPException(422, f"housekeeping must be one of {HOUSEKEEPING}")
    r = await _owned(session, Room, principal, room_id, "room")
    r.housekeeping, r.updated_at = body.housekeeping, _now()
    await session.commit()
    return _room_out(r)


@router.get("/bookings")
async def list_bookings(
    from_: date | None = Query(None, alias="from"),
    to: date | None = None,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """Stays touching [from, to): by default today and the next 30 days,
    plus everyone still in the house."""
    today = local_date(_now(), await business_tz(principal.org_id))
    start, end = from_ or today, to or (today + timedelta(days=30))
    q = select(Booking, Room).join(Room, Room.id == Booking.room_id).where(
        Booking.org_id == _org(principal),
        (Booking.status == "in_house") | ((Booking.check_in < end) & (Booking.check_out > start)),
    )
    rows = (await session.execute(q.order_by(Booking.check_in, Room.name))).all()
    return [_booking_out(b, r) for b, r in rows]


@router.post("/bookings", status_code=201)
async def add_booking(
    body: BookingIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    room = await _owned(session, Room, principal, body.room_id, "room", lock=True)
    b = await _book(session, room, body, "booked", "desk")
    await session.commit()
    return _booking_out(b, room)


@router.patch("/bookings/{booking_id}")
async def update_booking(
    booking_id: uuid.UUID,
    body: BookingPatch,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Change the dates or the room (checked against other stays), confirm
    a website request (status booked) or cancel."""
    b = await _owned(session, Booking, principal, booking_id, "booking", lock=True)
    if b.status in ("checked_out", "cancelled"):
        raise HTTPException(409, f"this stay is {b.status.replace('_', ' ')}")
    changes = body.model_dump(exclude_unset=True)
    status = changes.pop("status", None)
    if status is not None:
        allowed = {"requested": ("booked", "cancelled"), "booked": ("cancelled",), "in_house": ()}[b.status]
        if status not in allowed:
            raise HTTPException(409, f"a {b.status.replace('_', ' ')} stay can't become {status}")
        b.status = status
    if b.status == "in_house" and changes.get("check_in", b.check_in) != b.check_in:
        raise HTTPException(409, "the guest has checked in; change the check-out date instead")
    room_id = changes.get("room_id") or b.room_id
    room = await _owned(session, Room, principal, room_id, "room", lock=True)
    check_in, check_out = changes.get("check_in") or b.check_in, changes.get("check_out") or b.check_out
    if b.status != "cancelled" and ({"room_id", "check_in", "check_out"} & changes.keys()):
        _check_dates(check_in, check_out)
        clash = await _clash(session, room.id, check_in, check_out, skip=b.id)
        if clash is not None:
            raise HTTPException(409, f"{room.name} is taken from {clash.check_in:%d %b} to {clash.check_out:%d %b}")
    b.room_id, b.check_in, b.check_out = room.id, check_in, check_out
    for k in ("guests", "rate_cents", "note"):
        if changes.get(k) is not None:
            setattr(b, k, changes[k].strip() if isinstance(changes[k], str) else changes[k])
    b.updated_at = _now()
    await session.commit()
    return _booking_out(b, room)


@router.post("/bookings/{booking_id}/check-in")
async def check_in(
    booking_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    b = await _owned(session, Booking, principal, booking_id, "booking", lock=True)
    if b.status != "booked":
        raise HTTPException(409, "only a confirmed booking can check in")
    room = await session.get(Room, b.room_id)
    if room.housekeeping == "out_of_order":
        raise HTTPException(409, f"{room.name} is out of order; move the guest to another room")
    b.status, b.updated_at = "in_house", _now()
    await session.commit()
    return _booking_out(b, room)


async def _folio(session: AsyncSession, b: Booking) -> tuple[list[dict], list[dict]]:
    """The stay's bill: the nights, then each meal or drink charged to the room."""
    room = await session.get(Room, b.room_id)
    nights = _nights(b)
    stay = f"Room {room.name}, {nights} night{'s' if nights != 1 else ''}"
    if b.deposit_paid_cents:
        # The deposit was its own sale: this bill charges the rest of the room,
        # never a negative line (eTIMS takes none).
        # shortcut: a deposit above the room charge isn't carried to meals; refund the difference by hand.
        lines = [{"description": f"{stay}, less the deposit paid ({b.deposit_invoice})", "quantity": 1,
                  "unit_price_cents": max(0, nights * b.rate_cents - b.deposit_paid_cents), "tax_code": ""}]
    else:
        lines = [{"description": stay, "quantity": nights, "unit_price_cents": b.rate_cents, "tax_code": ""}]
    charged = list(
        (await session.execute(select(Order).where(Order.booking_id == b.id, Order.status == "charged").order_by(Order.closed_at))).scalars()
    )
    all_lines = await _lines(session, [o.id for o in charged])
    tables = {t.id: t.name for t in (await session.execute(select(DiningTable).where(DiningTable.org_id == b.org_id))).scalars()}
    orders = []
    for o in charged:
        lines += _bill_lines(o, all_lines[o.id])
        sub, service = _totals(o, all_lines[o.id])
        orders.append({"id": str(o.id), "closed_at": o.closed_at, "total_cents": sub + service,
                       "where": f"Table {tables[o.table_id]}" if o.table_id in tables else (o.label or "Takeaway")})
    return lines, orders


@router.get("/bookings/{booking_id}/folio")
async def folio(
    booking_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """The guest's bill so far, and what the till loads at check-out."""
    b = await _owned(session, Booking, principal, booking_id, "booking")
    lines, orders = await _folio(session, b)
    room = await session.get(Room, b.room_id)
    return {
        "booking": _booking_out(b, room),
        "bill_ref": f"hospitality:booking:{b.id}",
        "title": f"{b.guest_name}, room {room.name}",
        "lines": lines,
        "charges": orders,
        "total_cents": sum(ln["quantity"] * ln["unit_price_cents"] for ln in lines),
    }


@router.get("/bookings/{booking_id}/deposit")
async def deposit_bill(
    booking_id: uuid.UUID,
    amount_cents: int = Query(gt=0),
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """What the till loads for "Take deposit": part of the room paid ahead.
    Check-out then charges only what's left of the room."""
    b = await _owned(session, Booking, principal, booking_id, "booking")
    if b.status not in ("requested", "booked", "in_house") or b.paid_at is not None:
        raise HTTPException(409, "this stay takes no deposit now")
    left = _nights(b) * b.rate_cents - b.deposit_paid_cents
    if amount_cents > left:
        raise HTTPException(422, "a deposit can't be more than what's left of the room charge")
    room = await session.get(Room, b.room_id)
    return {
        "bill_ref": f"hospitality:deposit:{b.id}",
        "title": f"{b.guest_name}, deposit",
        "lines": [{"description": f"Deposit: room {room.name}, {b.check_in:%d %b} to {b.check_out:%d %b}", "quantity": 1,
                   "unit_price_cents": amount_cents, "tax_code": ""}],
    }


@router.post("/bookings/{booking_id}/check-out")
async def check_out(
    booking_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """The guest leaves: the room needs cleaning. Take payment first (the
    till); a stay may still leave unpaid on a company's account."""
    b = await _owned(session, Booking, principal, booking_id, "booking", lock=True)
    if b.status != "in_house":
        raise HTTPException(409, "only a guest in the house can check out")
    room = await session.get(Room, b.room_id, with_for_update=True)
    b.status, b.updated_at = "checked_out", _now()
    room.housekeeping, room.updated_at = "dirty", _now()
    await session.commit()
    return _booking_out(b, room)


# --- paid at the till --------------------------------------------------------

hooks = APIRouter(prefix="/internal/webhooks", tags=["webhooks"])


@hooks.post("/stock-level", dependencies=[Depends(require_kernel_token)], status_code=204)
async def stock_level(body: dict, session: AsyncSession = Depends(get_session)):
    """inventory.stock.out / .back: an ingredient ran out or came back, so
    the website menu hides or shows the dishes that need it."""
    org_id = body["org_id"]
    await set_org_context(session, org_id)
    if not await first_delivery(session, body):
        return
    pid = str((body.get("payload") or {}).get("product_id") or "")
    if not pid:
        return
    if body.get("type") == "inventory.stock.out":
        await session.execute(
            text("INSERT INTO ingredients_out (org_id, product_id) VALUES (:o, :p) ON CONFLICT DO NOTHING"), {"o": org_id, "p": pid}
        )
    else:
        await session.execute(text("DELETE FROM ingredients_out WHERE org_id = :o AND product_id = :p"), {"o": org_id, "p": pid})
    await session.commit()


@hooks.post("/bill-paid", dependencies=[Depends(require_kernel_token)], status_code=204)
async def bill_paid(body: dict, session: AsyncSession = Depends(get_session)):
    """invoicing.bill.paid: the till took payment for one of this app's bills
    (bill_ref "hospitality:order:<id>", "hospitality:booking:<id>" or
    "hospitality:deposit:<id>"). A bill closes; its dishes' ingredients
    leave the till's store; a deposit counts against the stay."""
    org_id = body["org_id"]
    await set_org_context(session, org_id)
    if not await first_delivery(session, body):
        return
    p = body.get("payload", {})
    parts = str(p.get("bill_ref", "")).split(":")
    number = str(p.get("invoice_number", ""))
    try:
        kind, ref = parts[1], uuid.UUID(parts[2])
    except (IndexError, ValueError):
        await session.commit()
        return
    now = _now()
    if kind == "order":
        o = await session.get(Order, ref, with_for_update=True)
        if o is not None and str(o.org_id) == org_id and o.status == "open":
            o.status, o.invoice_number, o.closed_at = "paid", number, now
            if o.web_pay == "online":  # paid on the website: now it's cooked, and staff hear of it
                for ln in _live((await _lines(session, [o.id]))[o.id]):
                    ln.sent_at = ln.sent_at or now
                if o.web_notice:
                    await publish_event("hospitality.food_order.placed", org_id, o.web_notice, session=session)
            await _use_ingredients(session, org_id, number, (await _lines(session, [o.id]))[o.id], p.get("location_id"))
            # The waiter who took the order gets the sale in Minions (staff sales, targets).
            await publish_event(
                "hospitality.order.served",
                org_id,
                {"invoice_number": number, "amount_cents": int(p.get("amount_cents") or 0), "cashier_email": o.opened_by},
                session=session,
            )
    elif kind == "booking":
        b = await session.get(Booking, ref, with_for_update=True)
        if b is not None and str(b.org_id) == org_id and b.paid_at is None:
            b.paid_at, b.invoice_number, b.updated_at = now, number, now
    elif kind == "deposit":
        b = await session.get(Booking, ref, with_for_update=True)
        if b is not None and str(b.org_id) == org_id:
            b.deposit_paid_cents += max(0, int(p.get("amount_cents") or 0))
            b.deposit_invoice = ", ".join(x for x in (b.deposit_invoice, number) if x)[:200]
            b.updated_at = now
    await session.commit()


# --- the website (shop token only) -------------------------------------------

shop = APIRouter(prefix="/shop", tags=["shop"])


def shop_only(principal: Principal = Depends(get_current_principal)) -> Principal:
    if principal.via != "shop":
        raise HTTPException(403, "this is the website's menu and rooms")
    return principal


class StayIn(BaseModel):
    """"Book a stay" on the website: held for the business to confirm."""

    room_id: uuid.UUID
    check_in: date
    check_out: date
    guests: int = Field(default=1, ge=1, le=50)
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(default="", max_length=30)
    email: str = Field(default="", max_length=200, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")
    note: str = Field(default="", max_length=1000)


@shop.get("/menu")
async def shop_menu(principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)):
    """Dishes marked "Show on website" that are on today. No costs or recipes."""
    items = list(
        (
            await session.execute(
                select(MenuItem)
                .where(MenuItem.org_id == _org(principal), MenuItem.listed, MenuItem.available)
                .order_by(MenuItem.category, MenuItem.name)
            )
        ).scalars()
    )
    # A dish whose ingredient ran out isn't offered online (the kitchen can't make it).
    out = {str(r) for r in (await session.execute(text("SELECT product_id FROM ingredients_out WHERE org_id = :o"), {"o": str(_org(principal))})).scalars()}
    items = [m for m in items if not any(str(i.get("product_id")) in out for i in (m.recipe or []))]
    photos = await _photo_refs(session, "dish", [m.id for m in items])
    return [
        {"id": str(m.id), "name": m.name, "category": m.category, "price_cents": m.price_cents, "description": m.description,
         "options": m.options or [], "photos": photos[m.id]}
        for m in items
    ]


async def _listed_rooms(session: AsyncSession, principal: Principal) -> list[Room]:
    rows = await session.execute(
        select(Room).where(Room.org_id == _org(principal), Room.listed, Room.housekeeping != "out_of_order").order_by(Room.name)
    )
    return list(rows.scalars())


@shop.get("/rooms")
async def shop_rooms(principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)):
    rooms = await _listed_rooms(session, principal)
    photos = await _photo_refs(session, "room", [r.id for r in rooms])
    return [
        {"id": str(r.id), "name": r.name, "room_type": r.room_type, "rate_cents": r.rate_cents, "sleeps": r.sleeps,
         "description": r.description, "photos": photos[r.id]}
        for r in rooms
    ]


@shop.get("/{what}/{owner_id}/photos/{n}")
async def shop_photo(
    what: str, owner_id: uuid.UUID, n: int, principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)
):
    """A listed dish's or room's photo for the website."""
    if what not in OWNERS:
        raise HTTPException(404, "no photo")
    kind, model, _ = OWNERS[what]
    owner = await session.get(model, owner_id)
    if owner is None or owner.org_id != _org(principal) or not owner.listed:
        raise HTTPException(404, "no photo")
    ph = await session.get(Photo, (kind, owner_id, n))
    if ph is None:
        raise HTTPException(404, "no photo")
    return Response(content=ph.data, media_type=ph.content_type)


@shop.get("/rooms/availability")
async def shop_availability(
    check_in: date,
    check_out: date,
    principal: Principal = Depends(shop_only),
    session: AsyncSession = Depends(get_org_session),
):
    """The listed rooms free on every night from check_in to check_out."""
    _check_dates(check_in, check_out)
    free = []
    for r in await _listed_rooms(session, principal):
        if await _clash(session, r.id, check_in, check_out) is None:
            free.append(str(r.id))
    return {"free": free}


@shop.post("/stays", status_code=201)
async def request_stay(body: StayIn, principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)):
    """Holds the room as "requested" (nobody else can book those nights)
    until the business confirms or cancels it; a CRM deal too."""
    if not (body.phone.strip() or body.email.strip()):
        raise HTTPException(422, "leave a phone number or an email so they can reach you")
    room = await session.get(Room, body.room_id, with_for_update=True)
    if room is None or room.org_id != _org(principal) or not room.listed:
        raise HTTPException(404, "this room isn't on offer")
    today = local_date(_now(), await business_tz(principal.org_id))
    if body.check_in < today:
        raise HTTPException(422, "pick a check-in date from today")
    b = await _book(
        session, room,
        BookingIn(room_id=room.id, guest_name=body.name, phone=body.phone, email=body.email, guests=body.guests,
                  check_in=body.check_in, check_out=body.check_out, note=body.note),
        "requested", "website",
    )
    await publish_event(
        "hospitality.stay.requested",
        principal.org_id,
        {"booking_id": str(b.id), "room_name": room.name, "check_in": b.check_in.isoformat(), "check_out": b.check_out.isoformat(),
         "name": b.guest_name, "phone": b.phone, "email": b.email, "note": b.note},
        session=session,
    )
    await session.commit()
    return {"id": str(b.id), "status": b.status, "nights": _nights(b), "total_cents": _nights(b) * b.rate_cents}


class FoodLineIn(BaseModel):
    menu_item_id: uuid.UUID
    quantity: int = Field(default=1, ge=1, le=50)
    options: list[str] = Field(default_factory=list, max_length=10)
    note: str = Field(default="", max_length=200)


class FoodOrderIn(BaseModel):
    """Food ordered on the website. Prices come from the menu, never the page."""
    lines: list[FoodLineIn] = Field(min_length=1, max_length=30)
    name: str = Field(min_length=1, max_length=80)
    phone: str = Field(pattern=r"^\+?[0-9][0-9 ]{6,19}$")
    fulfilment: Literal["pickup", "delivery"] = "pickup"
    address: str = Field(default="", max_length=300)
    note: str = Field(default="", max_length=500)
    pay: Literal["online", "collection"] = "collection"


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def _web_order(session: AsyncSession, principal: Principal, order_id: uuid.UUID, token: str) -> Order:
    o = await session.get(Order, order_id)
    if (o is None or o.org_id != _org(principal) or not o.web_token_hash
            or not hmac.compare_digest(o.web_token_hash, _token_hash(token))):
        raise HTTPException(404, "order not found")
    return o


def _web_status(o: Order, lines: list[OrderLine]) -> str:
    if o.status == "void":
        return "cancelled"
    if o.status == "open" and o.web_pay == "online":
        return "awaiting_payment"
    live = _live(lines)
    if live and any(ln.served_at for ln in live) and all(ln.served_at or ln.station == "none" for ln in live):
        return "collected"
    if live and all(ln.ready_at for ln in live):
        return "ready"
    return "preparing"


def _web_out(o: Order, lines: list[OrderLine]) -> dict:
    sub, service = _totals(o, lines)
    return {
        "id": str(o.id), "number": o.id.hex[:8].upper(), "status": _web_status(o, lines), "pay": o.web_pay,
        "total_cents": sub + service,
        "lines": [{"name": ln.name, "quantity": ln.quantity, "price_cents": ln.price_cents} for ln in _live(lines)],
    }


@shop.post("/food-orders", status_code=201)
async def place_food_order(body: FoodOrderIn, principal: Principal = Depends(shop_only), session: AsyncSession = Depends(get_org_session)):
    """A takeaway order from the website, priced like a waiter's. Paid at
    collection: to the kitchen now, the till charges it. Paid online: to the
    kitchen once Paystack confirms (bill_paid). The token comes back once."""
    if body.fulfilment == "delivery" and not body.address.strip():
        raise HTTPException(422, "say where to deliver")
    how = "Pickup" if body.fulfilment == "pickup" else f"Delivery: {body.address.strip()}"
    token = secrets.token_urlsafe(24)
    o = Order(
        org_id=_org(principal), kind="takeaway", outlet="", guests=1,
        label=" · ".join(x for x in ("Online", body.name.strip(), body.phone.strip(), how, body.note.strip()) if x)[:600],
        opened_by="website", opened_at=_now(), web_pay=body.pay, web_token_hash=_token_hash(token),
    )
    session.add(o)
    await session.flush()
    now = _now()
    lines = []
    for li in body.lines:
        m = await session.get(MenuItem, li.menu_item_id)
        if m is None or m.org_id != o.org_id or not m.listed:
            raise HTTPException(404, "a dish in the basket isn't on the menu any more")
        ln = _new_line(o, m, li.quantity, li.options, li.note)
        if body.pay == "collection":
            ln.sent_at = ln.sent_at or now
        session.add(ln)
        lines.append(ln)
    out = _web_out(o, lines)
    o.web_notice = {
        # Everyone who may work Hospitality's orders, in this business only
        # (kernel inbox.Recipients); Guss relays it if it may read Hospitality.
        "to_can": "hospitality.write",
        "order_id": str(o.id), "number": out["number"],
        "from_name": body.name.strip(),
        "note": " ".join(x for x in (body.phone.strip(), body.address.strip() if body.fulfilment == "delivery" else "") if x),
        "description": ", ".join(f"{ln.quantity} × {ln.name}" for ln in lines)[:300],
        "amount_cents": out["total_cents"], "currency": await business_currency(str(o.org_id)),
        "method": body.fulfilment, "status": body.pay,
    }
    if body.pay == "collection":
        await publish_event("hospitality.food_order.placed", str(o.org_id), o.web_notice, session=session)
    await session.commit()
    return {**out, "token": token}


@shop.get("/food-orders/{order_id}")
async def track_food_order(
    order_id: uuid.UUID, token: str = Query(max_length=100), principal: Principal = Depends(shop_only),
    session: AsyncSession = Depends(get_org_session),
):
    o = await _web_order(session, principal, order_id, token)
    return _web_out(o, (await _lines(session, [o.id]))[o.id])


@shop.get("/food-orders/{order_id}/checkout")
async def food_order_checkout(
    order_id: uuid.UUID, token: str = Query(max_length=100), principal: Principal = Depends(shop_only),
    session: AsyncSession = Depends(get_org_session),
):
    """What the kernel sends to Invoicing's Paystack checkout: this order's
    own lines and total, and its bill_ref, so the payment closes it here."""
    o = await _web_order(session, principal, order_id, token)
    lines = (await _lines(session, [o.id]))[o.id]
    if o.web_pay != "online":
        raise HTTPException(409, "this order is paid at collection")
    if o.status != "open":
        raise HTTPException(409, "this order is paid already" if o.status == "paid" else "this order was cancelled")
    out = _web_out(o, lines)
    return {
        "number": out["number"], "status": "placed", "total_cents": out["total_cents"], "fulfilment": "food",
        "bill_ref": f"hospitality:order:{o.id}",
        "lines": [{"name": b["description"], "quantity": b["quantity"], "unit_price_cents": b["unit_price_cents"], "tax_code": b["tax_code"]}
                  for b in _bill_lines(o, lines)],
    }


app.include_router(router)
app.include_router(hooks)
app.include_router(shop)
