"""Hospitality (docs/HOSPITALITY-PLAN.md): bills on tables, the kitchen,
paying at the till, recipes taking stock, rooms, bookings and the website."""

import json
import uuid
from dataclasses import replace
from datetime import date, timedelta

from friday_common.db import make_engine
from friday_common.settings import get_settings
from friday_common.testing import make_principal
from sqlalchemy import text

FLOUR, OIL = str(uuid.uuid4()), str(uuid.uuid4())


async def _outbox(event_type: str) -> list[dict]:
    async with make_engine().connect() as conn:
        rows = await conn.execute(
            text(f'SELECT payload FROM "{get_settings().db_schema}".event_outbox WHERE type = :t ORDER BY created_at'),
            {"t": event_type},
        )
        return [p if isinstance(p, dict) else json.loads(p) for (p,) in rows]


async def _dish(client, **extra):
    body = {"name": "Chapati", "category": "Mains", "price_cents": 5_000, "recipe": [
        {"product_id": FLOUR, "name": "Flour", "quantity": "0.1", "unit_cost_cents": 12_000},
        {"product_id": OIL, "name": "Oil", "quantity": "0.02", "unit_cost_cents": 30_000},
    ], **extra}
    r = await client.post("/menu", json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def _table_bill(client, service_bp=0):
    t = (await client.post("/tables", json={"name": "4", "area": "Terrace"})).json()
    r = await client.post("/orders", json={"kind": "table", "table_id": t["id"], "guests": 2, "service_bp": service_bp})
    assert r.status_code == 201, r.text
    return r.json()


def _hook(principal, payload):
    return {"id": str(uuid.uuid4()), "org_id": principal.org_id, "payload": payload}


async def test_a_table_bill_from_order_to_paid(client, principal, kernel_auth_header):
    dish = await _dish(client)
    assert dish["cost_cents"] == 1_800  # 0.1 x 120.00 + 0.02 x 300.00
    soda = await _dish(client, name="Soda", category="Drinks", price_cents=8_000, station="none", recipe=[])
    bill = await _table_bill(client, service_bp=1000)

    await client.post(f"/orders/{bill['id']}/lines", json={"menu_item_id": dish["id"], "quantity": 3, "note": "no salt"})
    r = await client.post(f"/orders/{bill['id']}/lines", json={"menu_item_id": soda["id"], "quantity": 2})
    o = r.json()
    assert o["subtotal_cents"] == 31_000 and o["service_cents"] == 3_100 and o["total_cents"] == 34_100
    # A soda needs no cooking: it never shows in the kitchen.
    assert [ln["sent_at"] is not None for ln in o["lines"]] == [False, True]

    sent = await client.post(f"/orders/{bill['id']}/send")
    assert sent.status_code == 200 and [ln["name"] for ln in sent.json()["ticket"]] == ["Chapati"]
    assert (await client.post(f"/orders/{bill['id']}/send")).status_code == 409  # nothing new
    tickets = (await client.get("/kitchen")).json()
    assert len(tickets) == 1 and tickets[0]["where"] == "Table 4" and tickets[0]["lines"][0]["note"] == "no salt"
    ready = await client.post(f"/lines/{tickets[0]['lines'][0]['id']}/ready")
    assert ready.status_code == 200 and (await client.get("/kitchen")).json() == []

    till = (await client.get(f"/orders/{bill['id']}/bill")).json()
    assert till["bill_ref"] == f"hospitality:order:{bill['id']}" and till["title"] == "Table 4"
    assert [(x["description"], x["quantity"], x["unit_price_cents"]) for x in till["lines"]] == [
        ("Chapati (no salt)", 3, 5_000), ("Soda", 2, 8_000), ("Service charge 10%", 1, 3_100)]

    # The till's sale (Invoicing's invoicing.bill.paid) closes it, once.
    paid = {"bill_ref": till["bill_ref"], "invoice_number": "POS-20261216-ABC123", "location_id": None}
    for _ in range(2):
        h = await client.post("/internal/webhooks/bill-paid", headers=kernel_auth_header, json=_hook(principal, paid))
        assert h.status_code == 204
    o = (await client.get(f"/orders/{bill['id']}")).json()
    assert o["status"] == "paid" and o["invoice_number"] == "POS-20261216-ABC123"
    used = [e for e in await _outbox("hospitality.ingredients.used") if e["invoice_number"] == "POS-20261216-ABC123"]
    assert len(used) == 1
    assert sorted((x["product_id"], round(x["quantity"], 3)) for x in used[0]["lines"]) == sorted([(FLOUR, 0.3), (OIL, 0.06)])
    # The waiter who opened the bill gets the sale in Minions.
    served = [e for e in await _outbox("hospitality.order.served") if e["invoice_number"] == "POS-20261216-ABC123"]
    assert len(served) == 1 and served[0]["cashier_email"] == principal.email
    assert (await client.post(f"/orders/{bill['id']}/lines", json={"menu_item_id": dish["id"]})).status_code == 409


async def test_taking_food_off_after_the_kitchen_has_it_needs_a_reason(client):
    dish = await _dish(client)
    bill = await _table_bill(client)
    o = (await client.post(f"/orders/{bill['id']}/lines", json={"menu_item_id": dish["id"]})).json()
    line = o["lines"][0]["id"]
    await client.post(f"/orders/{bill['id']}/send")
    assert (await client.delete(f"/orders/{bill['id']}/lines/{line}")).status_code == 422
    r = await client.delete(f"/orders/{bill['id']}/lines/{line}", params={"reason": "guest changed mind"})
    assert r.status_code == 200 and r.json()["total_cents"] == 0 and r.json()["lines"][0]["void_reason"] == "guest changed mind"
    assert (await client.get(f"/orders/{bill['id']}/bill")).status_code == 409  # empty
    await client.post(f"/orders/{bill['id']}/lines", json={"menu_item_id": dish["id"]})
    await client.post(f"/orders/{bill['id']}/send")
    assert (await client.post(f"/orders/{bill['id']}/void", json={})).status_code == 422
    assert (await client.post(f"/orders/{bill['id']}/void", json={"reason": "walked out"})).json()["status"] == "void"


async def _room(client, **extra):
    r = await client.post("/rooms", json={"name": "101", "room_type": "Double", "rate_cents": 600_000, "sleeps": 2, **extra})
    assert r.status_code == 201, r.text
    return r.json()


def _stay(room, start: date, nights: int, **extra):
    return {"room_id": room["id"], "guest_name": "Achieng", "phone": "0711 000 000", "check_in": start.isoformat(),
            "check_out": (start + timedelta(days=nights)).isoformat(), **extra}


async def test_a_room_cannot_be_booked_twice_for_the_same_night(client):
    room = await _room(client)
    start = date.today() + timedelta(days=10)
    assert (await client.post("/bookings", json=_stay(room, start, 3))).status_code == 201
    clash = await client.post("/bookings", json=_stay(room, start + timedelta(days=2), 2))
    assert clash.status_code == 409
    # Back to back is fine: one leaves the morning the next arrives.
    assert (await client.post("/bookings", json=_stay(room, start + timedelta(days=3), 1))).status_code == 201
    assert (await client.post("/bookings", json=_stay(room, start, 0))).status_code == 422
    assert (await client.post("/bookings", json=_stay(room, start - timedelta(days=5), 1, guests=3))).status_code == 422


async def test_a_stay_with_room_charges_is_paid_at_check_out(client, principal, kernel_auth_header):
    room = await _room(client)
    dish = await _dish(client)
    b = (await client.post("/bookings", json=_stay(room, date.today(), 2))).json()
    bill = await _table_bill(client)
    await client.post(f"/orders/{bill['id']}/lines", json={"menu_item_id": dish["id"], "quantity": 2})
    # Not checked in yet: nothing goes on the room.
    assert (await client.post(f"/orders/{bill['id']}/charge", json={"booking_id": b["id"]})).status_code == 409
    assert (await client.post(f"/bookings/{b['id']}/check-in")).json()["status"] == "in_house"
    charged = await client.post(f"/orders/{bill['id']}/charge", json={"booking_id": b["id"]})
    assert charged.status_code == 200 and charged.json()["status"] == "charged"
    # The food was eaten: its ingredients leave now, not at check-out.
    ref = f"ROOM-{bill['id'][:8].upper()}"
    assert [e for e in await _outbox("hospitality.ingredients.used") if e["invoice_number"] == ref]

    f = (await client.get(f"/bookings/{b['id']}/folio")).json()
    assert [(x["description"], x["quantity"], x["unit_price_cents"]) for x in f["lines"]] == [
        ("Room 101, 2 nights", 2, 600_000), ("Chapati", 2, 5_000)]
    assert f["total_cents"] == 1_210_000 and f["bill_ref"] == f"hospitality:booking:{b['id']}"

    paid = {"bill_ref": f["bill_ref"], "invoice_number": "POS-20261216-ROOM01"}
    assert (await client.post("/internal/webhooks/bill-paid", headers=kernel_auth_header, json=_hook(principal, paid))).status_code == 204
    out = (await client.post(f"/bookings/{b['id']}/check-out")).json()
    assert out["status"] == "checked_out" and out["invoice_number"] == "POS-20261216-ROOM01" and out["paid_at"]
    assert (await client.get("/rooms")).json()[0]["housekeeping"] == "dirty"
    # The room is free again for those nights' leftovers.
    assert (await client.post("/bookings", json=_stay(room, date.today() + timedelta(days=1), 1))).status_code == 201


async def test_the_website_sees_listed_things_and_holds_a_requested_stay(client, principal, as_principal):
    await _dish(client, listed=True, description="Soft, layered")
    await _dish(client, name="Secret", listed=False)
    shown = await _room(client, listed=True)
    await _room(client, name="Staff room", listed=False)

    as_principal(replace(principal, role="shop", via="shop"))
    menu = (await client.get("/shop/menu")).json()
    assert [m["name"] for m in menu] == ["Chapati"] and "recipe" not in menu[0] and "cost_cents" not in menu[0]
    assert [r["name"] for r in (await client.get("/shop/rooms")).json()] == ["101"]
    start = date.today() + timedelta(days=5)
    q = {"check_in": start.isoformat(), "check_out": (start + timedelta(days=2)).isoformat()}
    assert (await client.get("/shop/rooms/availability", params=q)).json() == {"free": [shown["id"]]}
    stay = {"room_id": shown["id"], **q, "name": "Visitor", "email": "v@example.com", "guests": 2}
    r = await client.post("/shop/stays", json=stay)
    assert r.status_code == 201 and r.json()["total_cents"] == 1_200_000
    assert (await client.get("/shop/rooms/availability", params=q)).json() == {"free": []}
    assert (await client.post("/shop/stays", json=stay)).status_code == 409
    assert (await client.post("/shop/stays", json={**stay, "email": ""})).status_code == 422
    assert [e for e in await _outbox("hospitality.stay.requested") if e["booking_id"] == r.json()["id"]]

    as_principal(principal)
    assert (await client.get("/shop/menu")).status_code == 403
    booking = next(b for b in (await client.get("/bookings", params={"from": q["check_in"]})).json() if b["id"] == r.json()["id"])
    assert booking["status"] == "requested" and booking["source"] == "website"
    # Confirm it, then cancel it: the nights are free again.
    assert (await client.patch(f"/bookings/{booking['id']}", json={"status": "booked"})).json()["status"] == "booked"
    assert (await client.patch(f"/bookings/{booking['id']}", json={"status": "cancelled"})).json()["status"] == "cancelled"
    as_principal(replace(principal, role="shop", via="shop"))
    assert (await client.get("/shop/rooms/availability", params=q)).json() == {"free": [shown["id"]]}


async def test_rls_keeps_businesses_apart(client, as_principal):
    await _dish(client)
    room = await _room(client)
    as_principal(make_principal(role="admin"))
    assert (await client.get("/menu")).json() == []
    assert (await client.get("/rooms")).json() == []
    assert (await client.post("/bookings", json=_stay(room, date.today(), 1))).status_code == 404


async def test_food_ordered_on_the_website(client, principal, as_principal, kernel_auth_header):
    """docs/PLAN-ONLINE-FOOD-ORDERS.md: priced from the menu like a waiter's;
    paid at collection it goes to the kitchen at once, paid online only once
    Paystack's payment closes it; the token is the only way to track it."""
    dish = await _dish(client, listed=True, options=[{"name": "Egg", "price_cents": 2_000}])
    hidden = await _dish(client, name="Staff meal", listed=False)

    as_principal(replace(principal, role="shop", via="shop"))
    base = {"name": "Akinyi", "phone": "0712 345 678"}
    one = [{"menu_item_id": dish["id"], "quantity": 2, "options": ["Egg"], "price_cents": 1}]  # a page's price is ignored

    r = await client.post("/shop/food-orders", json={**base, "lines": one, "pay": "collection"})
    assert r.status_code == 201, r.text
    at_counter = r.json()
    assert at_counter["total_cents"] == 2 * (5_000 + 2_000) and at_counter["status"] == "preparing" and at_counter["token"]

    r = await client.post("/shop/food-orders", json={**base, "lines": one, "pay": "online", "fulfilment": "delivery", "address": "Kilimani, Rose Ave 4"})
    online = r.json()
    assert r.status_code == 201 and online["status"] == "awaiting_payment"
    track = lambda o, token=None: client.get(f"/shop/food-orders/{o['id']}", params={"token": token or o["token"]})  # noqa: E731
    assert (await track(online)).json()["status"] == "awaiting_payment"
    assert (await track(online, "wrong")).status_code == 404
    pay = (await client.get(f"/shop/food-orders/{online['id']}/checkout", params={"token": online["token"]})).json()
    assert pay["bill_ref"] == f"hospitality:order:{online['id']}" and pay["total_cents"] == 14_000
    assert pay["lines"] == [{"name": "Chapati + Egg", "quantity": 2, "unit_price_cents": 7_000, "tax_code": ""}]
    assert (await client.get(f"/shop/food-orders/{at_counter['id']}/checkout", params={"token": at_counter["token"]})).status_code == 409

    for bad, code in [
        ({**base, "lines": [{"menu_item_id": hidden["id"]}]}, 404),
        ({**base, "lines": [{"menu_item_id": dish["id"], "options": ["Caviar"]}]}, 422),
        ({**base, "lines": one, "fulfilment": "delivery"}, 422),
        ({**base, "phone": "call me", "lines": one}, 422),
        ({**base, "lines": []}, 422),
    ]:
        assert (await client.post("/shop/food-orders", json=bad)).status_code == code, bad

    # Staff hear of the counter order at once (bell and Guss, kernel inbox:
    # everyone allowed to work Hospitality's orders); of the online one only once paid.
    async def placed(oid):
        return [e for e in await _outbox("hospitality.food_order.placed") if e["order_id"] == oid]

    notice = await placed(at_counter["id"])
    assert len(notice) == 1 and notice[0]["to_can"] == "hospitality.write" and notice[0]["status"] == "collection"
    assert notice[0]["from_name"] == "Akinyi" and notice[0]["note"] == "0712 345 678" and notice[0]["amount_cents"] == 14_000
    assert notice[0]["description"] == "2 × Chapati + Egg" and notice[0]["method"] == "pickup"
    assert await placed(online["id"]) == []

    # The kitchen: the counter order at once, the online one not before it's paid.
    as_principal(principal)
    kitchen = lambda: client.get("/kitchen")  # noqa: E731
    on_screen = json.dumps((await kitchen()).json())
    assert at_counter["id"] in on_screen and online["id"] not in on_screen
    labels = {o["id"]: o["label"] for o in (await client.get("/orders")).json()}
    assert labels[online["id"]] == "Online · Akinyi · 0712 345 678 · Delivery: Kilimani, Rose Ave 4"

    paid = _hook(principal, {"bill_ref": pay["bill_ref"], "invoice_number": "WEB-1", "amount_cents": 14_000})
    assert (await client.post("/internal/webhooks/bill-paid", headers=kernel_auth_header, json=paid)).status_code == 204
    assert online["id"] in json.dumps((await kitchen()).json())
    paid_notice = await placed(online["id"])
    assert len(paid_notice) == 1 and paid_notice[0]["status"] == "online" and paid_notice[0]["note"] == "0712 345 678 Kilimani, Rose Ave 4"
    as_principal(replace(principal, role="shop", via="shop"))
    assert (await track(online)).json()["status"] == "preparing"
    assert (await client.get(f"/shop/food-orders/{online['id']}/checkout", params={"token": online["token"]})).status_code == 409
