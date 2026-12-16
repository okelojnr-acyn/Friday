"""The online shop's catalogue: a shop session sees what a shopper may
see, and nothing else; staff sessions can't use it."""

from friday_common import Principal
from friday_common.testing import make_principal

WEBP = b"RIFF\x1a\x00\x00\x00WEBPVP8 " + b"\x00" * 20  # as in test_product_images_variants


def as_shop(principal):
    return Principal(user_id="shop:key-1", org_id=principal.org_id, role="shop", email="", via="shop")


async def test_the_shop_sees_prices_and_stock_never_costs(client, principal, as_principal):
    tea = (await client.post("/products", json={"name": "Tea 500g", "category": "Drinks", "price_cents": 35000, "cost_cents": 20000})).json()
    await client.post("/products", json={"name": "Free sample", "price_cents": 0})
    delivery = (await client.post("/products", json={"name": "Delivery", "kind": "service", "price_cents": 20000})).json()
    await client.put(f"/products/{tea['id']}/image", content=WEBP, headers={"Content-Type": "image/webp"})

    # Staff sessions can't use the shop's routes.
    assert (await client.get("/shop/catalog")).status_code == 403

    as_principal(as_shop(principal))
    items = {p["name"]: p for p in (await client.get("/shop/catalog")).json()}
    assert set(items) == {"Tea 500g", "Delivery"}, "only priced products"
    t = items["Tea 500g"]
    assert t["price_cents"] == 35000 and t["category"] == "Drinks" and t["in_stock"] is False
    assert t["image_sha"], "photo listed"
    assert items["Delivery"]["in_stock"] is True, "services are always available"
    for p in items.values():
        assert not {"cost_cents", "on_hand_qty", "sku", "barcode", "reorder_point"} & set(p), p

    photo = await client.get(f"/shop/products/{tea['id']}/image")
    assert photo.status_code == 200 and photo.content == WEBP
    assert (await client.get(f"/shop/products/{delivery['id']}/image")).status_code == 404

    # Other routes refuse a shop session.
    assert (await client.get("/products")).status_code in (401, 403)


async def test_the_shop_prices_baskets_and_places_orders_itself(client, principal, as_principal):
    tea = (await client.post("/products", json={"name": "Tea 500g", "price_cents": 35000, "on_hand_qty": 3})).json()
    gone = (await client.post("/products", json={"name": "Rice 2kg", "price_cents": 40000})).json()
    delivery = (await client.post("/products", json={"name": "Delivery", "kind": "service", "price_cents": 20000})).json()
    staff_view = await client.get("/products")
    assert staff_view.status_code == 200
    as_principal(as_shop(principal))

    # The page's prices are never used; Inventory's are.
    q = (await client.post("/shop/quote", json={"lines": [{"product_id": tea["id"], "quantity": 2, "unit_price_cents": 1}, {"product_id": delivery["id"], "quantity": 1}]})).json()
    assert q["total_cents"] == 2 * 35000 + 20000 and q["problems"] == []
    q = (await client.post("/shop/quote", json={"lines": [{"product_id": tea["id"], "quantity": 4}, {"product_id": gone["id"], "quantity": 1}]})).json()
    assert {p["reason"] for p in q["problems"]} == {"not enough in stock"} and len(q["problems"]) == 2

    base = {"customer_name": "Wanjiru", "phone": "0711 111 111", "fulfilment": "pickup", "lines": [{"product_id": tea["id"], "quantity": 2}]}
    assert (await client.post("/shop/orders", json={**base, "phone": ""})).status_code == 422, "no way to reach them"
    assert (await client.post("/shop/orders", json={**base, "fulfilment": "delivery"})).status_code == 422, "no address"
    r = await client.post("/shop/orders", json={**base, "lines": [{"product_id": gone["id"], "quantity": 1}]})
    assert r.status_code == 409

    r = await client.post("/shop/orders", json=base)
    assert r.status_code == 201, r.text
    order = r.json()
    assert order["total_cents"] == 70000 and order["status"] == "placed" and order["number"].startswith("W") and order["token"]
    assert order["lines"] == [{"name": "Tea 500g", "variant_name": "", "unit_price_cents": 35000, "quantity": 2, "total_cents": 70000}]

    tracked = await client.get(f"/shop/orders/{order['id']}", params={"token": order["token"]})
    assert tracked.status_code == 200 and tracked.json()["number"] == order["number"] and "token" not in tracked.json()
    assert (await client.get(f"/shop/orders/{order['id']}", params={"token": "guess"})).status_code == 404


async def test_a_paid_order_takes_the_stock_and_shows_paid(client, principal, as_principal, kernel_auth_header):
    tea = (await client.post("/products", json={"name": "Tea 500g", "price_cents": 35000, "on_hand_qty": 5})).json()
    as_principal(as_shop(principal))
    order = (await client.post("/shop/orders", json={"customer_name": "Wanjiru", "phone": "0711 111 111", "fulfilment": "pickup", "lines": [{"product_id": tea["id"], "quantity": 2}]})).json()
    checkout = (await client.get(f"/shop/orders/{order['id']}/checkout", params={"token": order["token"]})).json()
    assert checkout["lines"][0]["product_id"] == tea["id"] and checkout["phone"] == "0711 111 111"
    assert (await client.get(f"/shop/orders/{order['id']}/checkout", params={"token": "x"})).status_code == 404

    # Invoicing's settle publishes the sale with the order id.
    sale = {"id": "evt-shop-1", "org_id": principal.org_id, "payload": {
        "invoice_number": "WEB-" + order["number"], "shop_order_id": order["id"],
        "lines": [{"product_id": tea["id"], "quantity": 2}]}}
    assert (await client.post("/internal/webhooks/pos-sale", headers=kernel_auth_header, json=sale)).status_code == 204
    tracked = (await client.get(f"/shop/orders/{order['id']}", params={"token": order["token"]})).json()
    assert tracked["status"] == "paid"
    as_principal(principal)
    assert (await client.get(f"/products/{tea['id']}")).json()["on_hand_qty"] == 3


async def test_staff_hide_products_and_an_order_holds_its_stock(client, principal, as_principal, kernel_auth_header):
    tea = (await client.post("/products", json={"name": "Tea 500g", "price_cents": 35000, "on_hand_qty": 5})).json()
    wholesale = (await client.post("/products", json={"name": "Tea carton", "price_cents": 900000, "sell_online": False})).json()
    shop = as_shop(principal)
    as_principal(shop)
    names = {p["name"] for p in (await client.get("/shop/catalog")).json()}
    assert "Tea 500g" in names and "Tea carton" not in names
    q = (await client.post("/shop/quote", json={"lines": [{"product_id": wholesale["id"], "quantity": 1}]})).json()
    assert q["problems"][0]["reason"] == "not for sale"

    order = (await client.post("/shop/orders", json={"customer_name": "A", "phone": "0711 111 111", "fulfilment": "pickup", "lines": [{"product_id": tea["id"], "quantity": 3}]})).json()
    q = (await client.post("/shop/quote", json={"lines": [{"product_id": tea["id"], "quantity": 3}]})).json()
    assert q["problems"] and q["problems"][0]["reason"] == "not enough in stock", "3 of 5 are held"
    assert (await client.get("/shop_orders")).status_code == 403, "a shop token can't see the staff queue"

    as_principal(principal)
    queue = (await client.get("/shop_orders")).json()
    mine = next(o for o in queue if o["id"] == order["id"])
    assert mine["customer_name"] == "A" and mine["phone"] == "0711 111 111" and mine["status"] == "placed"
    assert (await client.post(f"/shop_orders/{order['id']}/status", json={"status": "ready"})).status_code == 409, "not paid yet"
    r = await client.post(f"/shop_orders/{order['id']}/status", json={"status": "cancelled"})
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    as_principal(shop)
    assert (await client.post("/shop/quote", json={"lines": [{"product_id": tea["id"], "quantity": 3}]})).json()["problems"] == [], "cancelling frees it"

    paid = (await client.post("/shop/orders", json={"customer_name": "B", "phone": "0722 222 222", "fulfilment": "pickup", "lines": [{"product_id": tea["id"], "quantity": 1}]})).json()
    sale = {"id": "evt-shop-2", "org_id": principal.org_id, "payload": {"invoice_number": "WEB-" + paid["number"], "shop_order_id": paid["id"], "lines": [{"product_id": tea["id"], "quantity": 1}]}}
    await client.post("/internal/webhooks/pos-sale", headers=kernel_auth_header, json=sale)
    as_principal(principal)
    for step in ("ready", "completed"):
        r = await client.post(f"/shop_orders/{paid['id']}/status", json={"status": step})
        assert r.status_code == 200 and r.json()["status"] == step
    assert (await client.post(f"/shop_orders/{paid['id']}/status", json={"status": "cancelled"})).status_code == 409


async def test_variants_are_named_after_and_borrow_the_main_products_photo(client, principal, as_principal):
    # The main product is only a container: no price, so it's never listed.
    sugar = (await client.post("/products", json={"name": "Sugar", "category": "Groceries"})).json()
    kg1 = (await client.post("/products", json={"name": "Sugar 1 kg", "variant_of": sugar["id"], "variant_name": "1 kg", "price_cents": 16500})).json()
    kg2 = (await client.post("/products", json={"name": "Sugar 2 kg", "variant_of": sugar["id"], "variant_name": "2 kg", "price_cents": 32000})).json()
    hidden = (await client.post("/products", json={"name": "Sugar 50 kg", "variant_of": sugar["id"], "variant_name": "50 kg", "price_cents": 700000, "sell_online": False})).json()
    main_sha = (await client.put(f"/products/{sugar['id']}/image", content=WEBP, headers={"Content-Type": "image/webp"})).json()["image_sha"]
    own = WEBP + b"own"
    own_sha = (await client.put(f"/products/{kg2['id']}/image", content=own, headers={"Content-Type": "image/webp"})).json()["image_sha"]

    as_principal(as_shop(principal))
    items = {p["name"]: p for p in (await client.get("/shop/catalog")).json()}
    assert set(items) == {"Sugar 1 kg", "Sugar 2 kg"}, "no container, no unsold variant"
    assert items["Sugar 1 kg"]["group_name"] == "Sugar" and items["Sugar 1 kg"]["image_sha"] == main_sha
    assert items["Sugar 2 kg"]["image_sha"] == own_sha, "its own photo wins"

    assert (await client.get(f"/shop/products/{kg1['id']}/image")).content == WEBP, "the main product's photo"
    assert (await client.get(f"/shop/products/{kg2['id']}/image")).content == own
    # Neither the unsold main product nor an unsold variant shows its photo.
    assert (await client.get(f"/shop/products/{sugar['id']}/image")).status_code == 404
    assert (await client.get(f"/shop/products/{hidden['id']}/image")).status_code == 404


async def test_a_donation_is_an_order_with_nothing_to_pick(client, principal, as_principal, kernel_auth_header):
    from friday_common.testing import make_principal

    as_principal(as_shop(principal))
    assert (await client.post("/shop/donations", json={"amount_cents": 4_999, "name": "Amina"})).status_code == 422, "below 50"
    assert (await client.post("/shop/donations", json={"amount_cents": 100_000_001, "name": "Amina"})).status_code == 422
    assert (await client.post("/shop/donations", json={"amount_cents": 5_000, "name": "A", "email": "nope"})).status_code == 422
    r = await client.post("/shop/donations", json={"amount_cents": 100_000, "name": "Amina", "email": "a@cause.test", "note": "For books"})
    assert r.status_code == 201, r.text
    gift = r.json()
    assert set(gift) == {"id", "token", "number"} and gift["number"].startswith("D")
    checkout = (await client.get(f"/shop/orders/{gift['id']}/checkout", params={"token": gift["token"]})).json()
    assert (checkout["fulfilment"], checkout["status"], checkout["total_cents"]) == ("donation", "placed", 100_000)
    assert checkout["lines"] == [{"product_id": None, "name": "Donation", "variant_name": "", "unit_price_cents": 100_000, "quantity": 1}]

    # Paid like an order (Invoicing's sale names it); no stock moves.
    sale = {"id": "evt-gift-1", "org_id": principal.org_id, "payload": {
        "invoice_number": "WEB-" + gift["number"], "shop_order_id": gift["id"], "lines": []}}
    assert (await client.post("/internal/webhooks/pos-sale", headers=kernel_auth_header, json=sale)).status_code == 204
    assert (await client.get(f"/shop/orders/{gift['id']}", params={"token": gift["token"]})).json()["status"] == "paid"

    as_principal(principal)
    listed = next(o for o in (await client.get("/shop_orders")).json() if o["id"] == gift["id"])
    assert listed["fulfilment"] == "donation" and listed["note"] == "For books"
    assert (await client.post(f"/shop_orders/{gift['id']}/status", json={"status": "ready"})).status_code == 409
    assert (await client.post(f"/shop_orders/{gift['id']}/status", json={"status": "completed"})).status_code == 200
    # Another business doesn't see it.
    as_principal(make_principal(role="admin"))
    assert gift["id"] not in [o["id"] for o in (await client.get("/shop_orders")).json()]


async def test_staff_queue_filters_by_several_statuses(client, principal, as_principal, kernel_auth_header):
    tea = (await client.post("/products", json={"name": "Tea 500g", "price_cents": 35000, "on_hand_qty": 5})).json()
    as_principal(as_shop(principal))
    placed = (await client.post("/shop/orders", json={"customer_name": "A", "phone": "0711 111 111", "fulfilment": "pickup", "lines": [{"product_id": tea["id"], "quantity": 1}]})).json()
    paid = (await client.post("/shop/orders", json={"customer_name": "B", "phone": "0722 222 222", "fulfilment": "pickup", "lines": [{"product_id": tea["id"], "quantity": 1}]})).json()
    sale = {"id": "evt-shop-badge", "org_id": principal.org_id, "payload": {"invoice_number": "WEB-" + paid["number"], "shop_order_id": paid["id"], "lines": [{"product_id": tea["id"], "quantity": 1}]}}
    assert (await client.post("/internal/webhooks/pos-sale", headers=kernel_auth_header, json=sale)).status_code == 204
    as_principal(principal)
    waiting = (await client.get("/shop_orders", params=[("status", "paid"), ("status", "ready")])).json()
    assert [o["id"] for o in waiting] == [paid["id"]]
    assert [o["id"] for o in (await client.get("/shop_orders", params={"status": "placed"})).json()] == [placed["id"]]
    as_principal(make_principal(role="admin"))
    assert (await client.get("/shop_orders", params={"status": "paid"})).json() == []


async def test_a_website_sells_from_its_branch(client, principal, as_principal, kernel_auth_header):
    """My Store: a website set to sell from the East branch takes East's stock
    (the kernel passes the branch as Friday-Location on the shop's call)."""
    import uuid
    from dataclasses import replace

    west_loc, east_loc = str(uuid.uuid4()), str(uuid.uuid4())
    as_principal(replace(principal, role="admin"))
    west = (await client.post("/warehouses", json={"name": "West", "location_id": west_loc})).json()
    east = (await client.post("/warehouses", json={"name": "East", "location_id": east_loc})).json()
    tea = (await client.post("/products", json={"name": "Tea", "price_cents": 35000})).json()
    for wh in (west, east):
        r = await client.post(f"/products/{tea['id']}/adjust-stock", json={"delta": 5, "reason": "received", "warehouse_id": wh["id"]})
        assert r.status_code == 200, r.text
    as_principal(as_shop(principal))
    order = (await client.post("/shop/orders", headers={"Friday-Location": east_loc}, json={
        "customer_name": "Achieng", "phone": "0722 222 222", "fulfilment": "pickup",
        "lines": [{"product_id": tea["id"], "quantity": 2}]})).json()
    sale = {"id": "evt-shop-branch", "org_id": principal.org_id, "payload": {
        "invoice_number": "WEB-" + order["number"], "shop_order_id": order["id"],
        "lines": [{"product_id": tea["id"], "quantity": 2}]}}
    assert (await client.post("/internal/webhooks/pos-sale", headers=kernel_auth_header, json=sale)).status_code == 204
    as_principal(replace(principal, role="admin"))
    sold = [m for m in (await client.get("/stock_moves")).json() if float(m["qty_delta"]) < 0]
    assert [m["warehouse_id"] for m in sold] == [east["id"]]
