"""The restock rule (app/restock.py) and GET /restock reading the ledger."""

import json
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from friday_common.db import make_engine
from friday_common.settings import get_settings
from sqlalchemy import text

from app.restock import daily_rate, lead_time, overstock, plan_qty, suggest

D = Decimal
FOUR_A_DAY = [D(4)] * 28


def test_daily_rate_weighs_the_last_week_double():
    assert daily_rate(FOUR_A_DAY) == 4
    # Nothing for three weeks, 7 a day last week: (7*7*2) / (21 + 14) = 2.8
    assert daily_rate([D(0)] * 21 + [D(7)] * 7) == D("2.8")
    assert daily_rate([]) == 0


def test_lead_time_is_the_median_and_never_under_a_day():
    assert lead_time([]) == 2
    assert lead_time([D(3), D(9), D(4)]) == 4
    assert lead_time([D(2), D(4)]) == 3
    assert lead_time([D(0)]) == 1  # received the same day


def test_the_usual_supplier_days_until_orders_show_them():
    assert lead_time([], 5) == 5
    assert lead_time([], 0) == 1
    assert lead_time([D(3)], 9) == 3  # real orders win


def test_fresh_goods_are_ordered_daily_and_capped_by_shelf_life():
    # Milk: 10 a day, keeps 3 days, 1-day supplier, 5 on hand.
    # Weekly: 10*(1+7) + 5 - 5 = 80; fresh: 10*(1+1) + 5 - 5 = 20; cap 10*3 - 5 = 25 -> 20.
    assert suggest(D(5), D(0), D(1), [D(10)] * 28, D(1)).order_qty == 80
    assert suggest(D(5), D(0), D(1), [D(10)] * 28, D(1), shelf_life_days=3).order_qty == 20
    # Keeps 10 days (not fresh): weekly cycle, but never past 10 days' sales: min(80, 100 - 5) = 80; 5 days' keep caps it.
    assert suggest(D(5), D(0), D(1), [D(10)] * 28, D(1), shelf_life_days=10).order_qty == 80
    assert suggest(D(45), D(0), D(1), [D(10)] * 28, D(1), shelf_life_days=5).order_qty == 0  # 45 on hand already sells in 4.5 days


async def test_restock_days_are_saved_on_products(client):
    p = (await client.post("/products", json={"name": "Milk", "price_cents": 6500, "lead_time_days": 1, "shelf_life_days": 3})).json()
    assert (p["lead_time_days"], p["shelf_life_days"]) == (1, 3)
    r = await client.patch(f"/products/{p['id']}", json={"shelf_life_days": 4})
    assert r.status_code == 200 and r.json()["shelf_life_days"] == 4 and r.json()["lead_time_days"] == 1
    assert (await client.post("/products", json={"name": "X", "price_cents": 1, "shelf_life_days": 0})).status_code == 422


def test_selling_four_a_day_with_two_days_lead():
    # safety 4, reorder at ceil(4*2 + 4) = 12; order 4*(2+7) + 4 - 10 = 30
    s = suggest(D(10), D(0), D(1), FOUR_A_DAY, D(2))
    assert (s.flag, s.reorder_at, s.order_qty, s.order_units, s.days_left) == ("now", 12, 30, 30, D("2.5"))
    # bought by the dozen: 30 base units is 3 cartons
    assert suggest(D(10), D(0), D(12), FOUR_A_DAY, D(2)).order_units == 3


def test_plan_covers_the_horizon_plus_lead_and_safety():
    # 4 a day, 2-day lead, 10 on hand: 4*(30+2) + 4 - 10 = 122 over a month; nothing for what isn't selling.
    assert plan_qty(D(10), D(4), D(2), 30) == 122
    assert plan_qty(D(500), D(4), D(2), 1) == 0
    assert plan_qty(D(0), D(0), D(2), 30) == 0


def test_overstock_says_why_not_to_buy_more():
    assert overstock(D(50), D(0)) == "not_selling"
    assert overstock(D(100), D(2)) == "too_much"  # 50 days
    assert overstock(D(80), D(2)) == ""  # 40 days
    assert overstock(D(30), D(5), shelf_life_days=3) == "spoils"  # 6 days of milk that keeps 3
    assert overstock(D(0), D(0)) == ""


def test_soon_then_fine():
    assert suggest(D(20), D(0), D(1), FOUR_A_DAY, D(2)).flag == "soon"  # 20 <= 12 + 4*3
    assert suggest(D(40), D(0), D(1), FOUR_A_DAY, D(2)).flag == ""


def test_the_owners_reorder_point_wins():
    s = suggest(D(10), D(5), D(1), FOUR_A_DAY, D(2))
    assert (s.reorder_at, s.flag) == (5, "soon")


def test_no_sales_keeps_the_old_rule():
    s = suggest(D(3), D(10), D(1), [D(0)] * 28, D(2))
    assert (s.flag, s.order_qty, s.days_left) == ("now", 17, None)
    assert suggest(D(3), D(0), D(1), [], D(2)).flag == ""  # no point, no sales: never flagged


def test_a_restaurant_ingredient_in_kilos():
    # 0.6 kg of rice a day (recipes), 1 kg on hand, 3-day supplier, sold in 25 kg bags
    s = suggest(D(1), D(0), D(25), [D("0.6")] * 28, D(3))
    assert s.flag == "now" and s.order_units == 1 and s.reorder_at == 3


async def test_restock_reads_sales_and_supplier_lead_time(client, principal):
    fast = (await client.post("/products", json={"name": "Maize flour", "price_cents": 19000, "cost_cents": 150, "on_hand_qty": 10})).json()
    slow = (await client.post("/products", json={"name": "Candles", "price_cents": 2000, "on_hand_qty": 50})).json()
    await client.post("/products", json={"name": "Never sold", "price_cents": 100, "on_hand_qty": 1})
    org, now, sch = uuid.UUID(principal.org_id), datetime.now(UTC), get_settings().db_schema
    move = (
        f'INSERT INTO "{sch}".stock_moves (id, org_id, product_id, product_name, qty_delta, reason, reference, created_at)'
        " VALUES (:id, :org, :p, 'x', :q, 'pos_sale', :ref, :at)"
    )
    async with make_engine().begin() as conn:
        await conn.execute(text("SELECT set_config('app.current_org_id', :o, true)"), {"o": str(org)})
        for day in range(28):  # flour: 4 a day; candles: 1 a week (any hour: days roll back from now)
            at = now - timedelta(days=day, hours=1)
            await conn.execute(text(move), {"id": uuid.uuid4(), "org": org, "p": uuid.UUID(fast["id"]), "q": -4, "ref": f"F{day}", "at": at})
            if day % 7 == 0:
                await conn.execute(text(move), {"id": uuid.uuid4(), "org": org, "p": uuid.UUID(slow["id"]), "q": -1, "ref": f"C{day}", "at": at})
        # One flour order took 5 days to arrive.
        po = uuid.uuid4()
        await conn.execute(
            text(
                f'INSERT INTO "{sch}".purchase_orders (id, org_id, number, status, created_at, updated_at, received_at)'
                " VALUES (:id, :org, 'PO-T1', 'received', :c, :c, :r)"
            ),
            {"id": po, "org": org, "c": now - timedelta(days=12), "r": now - timedelta(days=7)},
        )
        await conn.execute(
            text(
                f'INSERT INTO "{sch}".purchase_order_lines (id, org_id, purchase_order_id, product_id, description, quantity)'
                " VALUES (:id, :org, :po, :p, 'flour', 10)"
            ),
            {"id": uuid.uuid4(), "org": org, "po": po, "p": uuid.UUID(fast["id"])},
        )

    r = await client.get("/restock")
    assert r.status_code == 200, r.text
    rows = r.json()
    assert [x["name"] for x in rows] == ["Maize flour"]  # candles last weeks; never-sold isn't flagged
    flour = rows[0]
    assert flour["flag"] == "now" and Decimal(str(flour["lead_days"])) == 5
    assert Decimal(str(flour["daily"])) == 4 and Decimal(str(flour["days_left"])) == D("2.5")
    # safety 4*5/2=10, order 4*(5+7)+10-10 = 48
    assert Decimal(str(flour["order_qty"])) == 48 and flour["order_units"] == 48

    # "Create purchase order" on the product orders the same amount.
    po = (await client.post(f"/purchase_orders/from-product/{fast['id']}")).json()
    assert Decimal(str(po["lines"][0]["quantity"])) == 48

    # The spend plan over a horizon: flour 4*(7+5) + 10 - 10 = 48 at 150 a unit; candles' 50 cover the week.
    plan = (await client.get("/restock/plan?days=7")).json()
    assert plan["days"] == 7 and plan["total_cents"] == 7200
    assert [(x["name"], Decimal(str(x["qty"]))) for x in plan["lines"]] == [("Maize flour", 48)]
    assert (await client.get("/restock/plan?days=1")).json()["total_cents"] == 24 * 150
    assert (await client.get("/restock/plan?days=0")).status_code == 422
    # Don't spend on: "Never sold" (1 on hand, nothing sold) and candles (50 at ~0.29 a day).
    over = {x["name"]: x["why"] for x in plan["overstock"]}
    assert over == {"Never sold": "not_selling", "Candles": "too_much"}


async def test_variance_shows_waste_and_what_counts_found_missing(client, kernel_auth_header, principal):
    rice = (await client.post("/products", json={"name": "Rice", "price_cents": 20000, "cost_cents": 15000, "on_hand_qty": 10})).json()
    oil = (await client.post("/products", json={"name": "Oil", "price_cents": 30000, "cost_cents": 25000, "on_hand_qty": 5})).json()
    # Dishes sold: 2.5 kg of rice and 0.5 L of oil through recipes.
    sale = {
        "id": str(uuid.uuid4()),
        "org_id": principal.org_id,
        "payload": {
            "invoice_number": "POS-VAR-1",
            "location_id": None,
            "lines": [
                {"product_id": rice["id"], "quantity": 2.5, "unit_cost_cents": 15000, "uom_factor": 1.0},
                {"product_id": oil["id"], "quantity": 0.5, "unit_cost_cents": 25000, "uom_factor": 1.0},
            ],
        },
    }
    assert (await client.post("/internal/webhooks/pos-sale", headers=kernel_auth_header, json=sale)).status_code == 204
    # 1 kg of rice spoiled; the count found 0.5 kg more missing. Oil counted right.
    for body in ({"delta": -1, "reason": "write_off"}, {"delta": -0.5, "reason": "manual_adjustment", "reference": "stock count"}):
        assert (await client.post(f"/products/{rice['id']}/adjust-stock", json=body)).status_code == 200

    v = (await client.get("/variance?days=7")).json()
    assert [r["name"] for r in v["rows"]] == ["Rice"]  # oil: no waste, no gap
    r = v["rows"][0]
    assert Decimal(str(r["sold"])) == D("2.5") and Decimal(str(r["wasted"])) == 1 and Decimal(str(r["count_gap"])) == D("-0.5")
    assert (r["wasted_value_cents"], r["gap_value_cents"]) == (15000, -7500)
    assert (v["wasted_value_cents"], v["gap_value_cents"]) == (15000, -7500)
    # No warehouses set up: the losses sit under no store.
    assert v["by_location"] == [{"location_id": None, "wasted_value_cents": 15000, "gap_value_cents": -7500}]

    # Oil spoiled at the Bamburi store's warehouse: that store's loss.
    bamburi = str(uuid.uuid4())
    wh = (await client.post("/warehouses", json={"name": "Bamburi shelf", "location_id": bamburi})).json()
    body = {"delta": -1, "reason": "write_off", "warehouse_id": wh["id"]}
    assert (await client.post(f"/products/{oil['id']}/adjust-stock", json=body)).status_code == 200
    v = (await client.get("/variance?days=7")).json()
    assert v["by_location"] == [
        {"location_id": bamburi, "wasted_value_cents": 25000, "gap_value_cents": 0},
        {"location_id": None, "wasted_value_cents": 15000, "gap_value_cents": -7500},
    ]


async def test_restock_days_roll_back_from_now_not_from_midnight(client, principal):
    """Just after midnight, yesterday's sales still count as the last day
    (not an empty 'today')."""
    p = (await client.post("/products", json={"name": "Bread", "price_cents": 6500, "on_hand_qty": 1})).json()
    org, now, sch = uuid.UUID(principal.org_id), datetime.now(UTC), get_settings().db_schema
    async with make_engine().begin() as conn:
        await conn.execute(text("SELECT set_config('app.current_org_id', :o, true)"), {"o": str(org)})
        for day in range(28):
            await conn.execute(
                text(
                    f'INSERT INTO "{sch}".stock_moves (id, org_id, product_id, product_name, qty_delta, reason, reference, created_at)'
                    " VALUES (:id, :org, :p, 'x', -2, 'pos_sale', :ref, :at)"
                ),
                {"id": uuid.uuid4(), "org": org, "p": uuid.UUID(p["id"]), "ref": f"B{day}", "at": now - timedelta(days=day, minutes=30 + 60 * 23)},
            )
    row = next(r for r in (await client.get("/restock")).json() if r["name"] == "Bread")
    assert Decimal(str(row["daily"])) == 2


async def test_running_out_and_coming_back_are_told_to_hospitality(client, kernel_auth_header, principal):
    oil = (await client.post("/products", json={"name": "Oil", "price_cents": 30000, "on_hand_qty": 1})).json()
    sch = get_settings().db_schema
    async with make_engine().begin() as conn:
        await conn.execute(text(f'DELETE FROM "{sch}".event_outbox'))
    sale = {
        "id": str(uuid.uuid4()), "org_id": principal.org_id,
        "payload": {"invoice_number": "POS-OUT-1", "location_id": None,
                    "lines": [{"product_id": oil["id"], "quantity": 1, "unit_cost_cents": 30000, "uom_factor": 1.0}]},
    }
    assert (await client.post("/internal/webhooks/pos-sale", headers=kernel_auth_header, json=sale)).status_code == 204
    assert (await client.post(f"/products/{oil['id']}/adjust-stock", json={"delta": 5, "reason": "received"})).status_code == 200
    async with make_engine().begin() as conn:
        rows = (await conn.execute(text(f"SELECT type, payload FROM \"{sch}\".event_outbox WHERE type LIKE 'inventory.stock.%' ORDER BY created_at"))).all()
    assert [r[0] for r in rows] == ["inventory.stock.out", "inventory.stock.back"]
    assert all((r[1] if isinstance(r[1], dict) else json.loads(r[1]))["product_id"] == oil["id"] for r in rows)
