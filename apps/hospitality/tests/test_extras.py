"""Outlets and their prices, priced add-ons, splitting a bill, a stay's
deposit, and photos of dishes and rooms (docs/HOSPITALITY-PLAN.md)."""

import uuid
from dataclasses import replace
from datetime import date, timedelta

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


def _hook(principal, payload):
    return {"id": str(uuid.uuid4()), "org_id": principal.org_id, "payload": payload}


async def test_an_outlet_has_its_own_prices_and_a_dish_can_be_off_there(client):
    beer = (await client.post("/menu", json={"name": "Tusker", "price_cents": 30_000, "station": "none",
                                              "outlet_prices": {"Pool bar": 35_000, "Restaurant": None}})).json()
    assert beer["outlet_prices"] == {"Pool bar": 35_000, "Restaurant": None}
    pool = (await client.post("/tables", json={"name": "P1", "outlet": "Pool bar"})).json()
    rest = (await client.post("/tables", json={"name": "R1", "outlet": "Restaurant"})).json()
    bar = (await client.post("/tables", json={"name": "B1"})).json()

    async def bill(table):
        return (await client.post("/orders", json={"kind": "table", "table_id": table["id"]})).json()

    o = await bill(pool)
    assert o["outlet"] == "Pool bar"
    assert (await client.post(f"/orders/{o['id']}/lines", json={"menu_item_id": beer["id"]})).json()["total_cents"] == 35_000
    assert (await client.post(f"/orders/{(await bill(rest))['id']}/lines", json={"menu_item_id": beer["id"]})).status_code == 409
    assert (await client.post(f"/orders/{(await bill(bar))['id']}/lines", json={"menu_item_id": beer["id"]})).json()["total_cents"] == 30_000


async def test_priced_add_ons_ride_on_the_line(client):
    burger = (await client.post("/menu", json={"name": "Burger", "price_cents": 80_000,
                                                "options": [{"name": "Extra cheese", "price_cents": 10_000}, {"name": "No bun"}]})).json()
    t = (await client.post("/tables", json={"name": "7"})).json()
    o = (await client.post("/orders", json={"kind": "table", "table_id": t["id"]})).json()
    r = await client.post(f"/orders/{o['id']}/lines", json={"menu_item_id": burger["id"], "quantity": 2, "options": ["Extra cheese", "No bun"]})
    line = r.json()["lines"][0]
    assert line["name"] == "Burger + Extra cheese, No bun" and line["price_cents"] == 90_000 and r.json()["total_cents"] == 180_000
    assert [x["name"] for x in line["options"]] == ["Extra cheese", "No bun"]
    bad = await client.post(f"/orders/{o['id']}/lines", json={"menu_item_id": burger["id"], "options": ["Gold leaf"]})
    assert bad.status_code == 422


async def test_split_a_bill_so_each_pays_for_their_own(client):
    tea = (await client.post("/menu", json={"name": "Tea", "price_cents": 5_000, "station": "none"})).json()
    cake = (await client.post("/menu", json={"name": "Cake", "price_cents": 20_000, "station": "none"})).json()
    t = (await client.post("/tables", json={"name": "9"})).json()
    o = (await client.post("/orders", json={"kind": "table", "table_id": t["id"], "service_bp": 1000})).json()
    await client.post(f"/orders/{o['id']}/lines", json={"menu_item_id": tea["id"]})
    full = (await client.post(f"/orders/{o['id']}/lines", json={"menu_item_id": cake["id"]})).json()
    cake_line = next(x["id"] for x in full["lines"] if x["name"] == "Cake")
    assert (await client.post(f"/orders/{o['id']}/split", json={"line_ids": [x["id"] for x in full["lines"]]})).status_code == 422
    new = await client.post(f"/orders/{o['id']}/split", json={"line_ids": [cake_line]})
    assert new.status_code == 201
    assert new.json()["table_id"] == t["id"] and new.json()["total_cents"] == 22_000  # with its own 10% service
    assert (await client.get(f"/orders/{o['id']}")).json()["total_cents"] == 5_500
    assert len([x for x in (await client.get("/orders")).json() if x["table_id"] == t["id"]]) == 2


async def test_a_deposit_is_its_own_sale_and_check_out_charges_the_rest(client, principal, kernel_auth_header):
    room = (await client.post("/rooms", json={"name": "201", "rate_cents": 500_000})).json()
    b = (await client.post("/bookings", json={"room_id": room["id"], "guest_name": "Njeri", "check_in": date.today().isoformat(),
                                             "check_out": (date.today() + timedelta(days=3)).isoformat()})).json()
    assert (await client.get(f"/bookings/{b['id']}/deposit", params={"amount_cents": 1_600_000})).status_code == 422
    dep = (await client.get(f"/bookings/{b['id']}/deposit", params={"amount_cents": 500_000})).json()
    assert dep["bill_ref"] == f"hospitality:deposit:{b['id']}" and dep["lines"][0]["unit_price_cents"] == 500_000
    paid = {"bill_ref": dep["bill_ref"], "invoice_number": "POS-DEP1", "amount_cents": 500_000}
    for _ in range(2):  # a retried delivery counts once
        hook = _hook(principal, paid)
        hook["id"] = "dep-evt-1"
        assert (await client.post("/internal/webhooks/bill-paid", headers=kernel_auth_header, json=hook)).status_code == 204
    f = (await client.get(f"/bookings/{b['id']}/folio")).json()
    assert f["booking"]["deposit_paid_cents"] == 500_000
    assert f["lines"] == [{"description": "Room 201, 3 nights, less the deposit paid (POS-DEP1)", "quantity": 1,
                           "unit_price_cents": 1_000_000, "tax_code": ""}]
    assert all(x["unit_price_cents"] >= 0 for x in f["lines"])


async def test_photos_of_dishes_and_rooms_reach_the_website_when_listed(client, principal, as_principal):
    dish = (await client.post("/menu", json={"name": "Pilau", "price_cents": 45_000, "listed": True})).json()
    room = (await client.post("/rooms", json={"name": "301", "rate_cents": 400_000})).json()
    assert (await client.put(f"/menu/{dish['id']}/photos", content=b"x", headers={"content-type": "text/plain"})).status_code == 415
    r = await client.put(f"/menu/{dish['id']}/photos", content=PNG, headers={"content-type": "image/png"})
    assert r.status_code == 201 and r.json()["n"] == 1
    await client.put(f"/rooms/{room['id']}/photos", content=PNG, headers={"content-type": "image/png"})
    assert (await client.get("/menu")).json()[0]["photos"][0]["sha"] == r.json()["sha"]
    assert (await client.get(f"/rooms/{room['id']}/photos/1")).status_code == 200

    as_principal(replace(principal, role="shop", via="shop"))
    menu = (await client.get("/shop/menu")).json()
    assert menu[0]["photos"] == [{"n": 1, "sha": r.json()["sha"]}]
    assert (await client.get(f"/shop/menu/{dish['id']}/photos/1")).headers["content-type"] == "image/png"
    # A room that isn't on the website shows no photo.
    assert (await client.get(f"/shop/rooms/{room['id']}/photos/1")).status_code == 404

    as_principal(principal)
    assert (await client.delete(f"/menu/{dish['id']}")).status_code == 204


async def test_a_room_added_by_mistake_can_go_but_not_one_with_bookings(client):
    spare = (await client.post("/rooms", json={"name": "Typo", "rate_cents": 1})).json()
    used = (await client.post("/rooms", json={"name": "401", "rate_cents": 300_000})).json()
    await client.post("/bookings", json={"room_id": used["id"], "guest_name": "Ann", "check_in": date.today().isoformat(),
                                         "check_out": (date.today() + timedelta(days=1)).isoformat()})
    assert (await client.delete(f"/rooms/{used['id']}")).status_code == 409
    assert (await client.delete(f"/rooms/{spare['id']}")).status_code == 204


async def test_quantity_changes_until_sent_and_ready_food_is_marked_served(client):
    dish = (await client.post("/menu", json={"name": "Stew", "price_cents": 30_000})).json()
    t = (await client.post("/tables", json={"name": "12"})).json()
    o = (await client.post("/orders", json={"kind": "table", "table_id": t["id"]})).json()
    line = (await client.post(f"/orders/{o['id']}/lines", json={"menu_item_id": dish["id"]})).json()["lines"][0]
    r = await client.patch(f"/orders/{o['id']}/lines/{line['id']}", json={"quantity": 3})
    assert r.status_code == 200 and r.json()["total_cents"] == 90_000
    await client.post(f"/orders/{o['id']}/send")
    assert (await client.patch(f"/orders/{o['id']}/lines/{line['id']}", json={"quantity": 1})).status_code == 409
    assert (await client.post(f"/lines/{line['id']}/served")).status_code == 409  # not ready yet
    await client.post(f"/lines/{line['id']}/ready")
    served = await client.post(f"/lines/{line['id']}/served")
    assert served.status_code == 200 and served.json()["served_at"]


async def test_the_website_menu_hides_a_dish_whose_ingredient_ran_out(client, principal, as_principal, kernel_auth_header):
    rice, oil = str(uuid.uuid4()), str(uuid.uuid4())
    recipe = [{"product_id": rice, "name": "Rice", "quantity": "0.2"}, {"product_id": oil, "name": "Oil", "quantity": "0.03"}]
    await client.post("/menu", json={"name": "Pilau", "price_cents": 45_000, "listed": True, "recipe": recipe})
    await client.post("/menu", json={"name": "Tea", "price_cents": 5_000, "listed": True})
    hook = lambda typ: {**_hook(principal, {"product_id": rice}), "type": typ}  # noqa: E731
    online = lambda: client.get("/shop/menu")  # noqa: E731

    r = await client.post("/internal/webhooks/stock-level", json=hook("inventory.stock.out"), headers=kernel_auth_header)
    assert r.status_code == 204
    assert (await client.post("/internal/webhooks/stock-level", json=hook("inventory.stock.out"))).status_code == 401
    as_principal(replace(principal, role="shop", via="shop"))
    assert [d["name"] for d in (await online()).json()] == ["Tea"]

    as_principal(principal)
    await client.post("/internal/webhooks/stock-level", json=hook("inventory.stock.back"), headers=kernel_auth_header)
    as_principal(replace(principal, role="shop", via="shop"))
    assert sorted(d["name"] for d in (await online()).json()) == ["Pilau", "Tea"]
