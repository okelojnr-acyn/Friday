"""Import batches (Friday Host import jobs): what a batch created can be
undone, what's been used since is kept; opening stock is counted in once
per batch, product and store, and booked like a stock count."""

import json
import uuid
from dataclasses import replace

from sqlalchemy import text

from friday_common.db import make_engine
from friday_common.settings import get_settings


def batch(rows, batch_id=None, source="stock.xlsx"):
    body = {"source": source, "rows": rows}
    if batch_id:
        body["batch_id"] = batch_id
    return body


async def stock_events(org_id):
    async with make_engine().begin() as conn:
        rows = await conn.execute(
            text(f'SELECT payload FROM "{get_settings().db_schema}".event_outbox WHERE type = \'inventory.stock.adjusted\' AND org_id = :org ORDER BY created_at'),
            {"org": org_id},
        )
        return [p if isinstance(p, dict) else json.loads(p) for (p,) in rows.all()]


async def products_by_sku(client):
    return {p["sku"]: p for p in (await client.get("/products")).json()}


async def test_undo_removes_what_the_batch_made_and_keeps_what_was_used(client, as_principal, principal):
    as_principal(replace(principal, role="admin"))
    # Imported before, without a batch: the batch only updates it.
    await client.post("/import/product", json=batch([{"external_id": "P-0", "values": {"name": "Salt", "sku": "SAL"}}]))
    job = str(uuid.uuid4())
    r = await client.post(
        "/import/product",
        json=batch(
            [
                {"external_id": "P-0", "values": {"name": "Salt 1kg", "sku": "SAL"}},
                {"external_id": "P-1", "values": {"name": "Sugar", "sku": "SUG", "unit": "kgs", "description": "Brown, loose"}},
                {"external_id": "P-2", "values": {"name": "Rice", "sku": "RIC"}},
            ],
            job,
        ),
    )
    assert r.json() == {"inserted": 2, "updated": 1, "errors": []}
    products = await products_by_sku(client)
    assert products["SUG"]["description"] == "Brown, loose"
    kg = next(u for u in (await client.get("/units_of_measure")).json() if u["code"] == "kg")
    assert products["SUG"]["base_uom_id"] == products["SUG"]["sales_uom_id"] == kg["id"]

    # Rice is sold before the undo.
    sold = await client.post(f"/products/{products['RIC']['id']}/adjust-stock", json={"delta": -1, "reason": "sale"})
    assert sold.status_code == 200, sold.text

    undo = await client.delete(f"/import/batches/{job}")
    assert undo.status_code == 200, undo.text
    assert undo.json() == {"deleted": 1, "kept": 1, "removed": {"product": 1}, "kept_rows": [{"entity": "product", "external_id": "P-2", "reason": "kept, in use"}]}
    products = await products_by_sku(client)
    assert set(products) == {"SAL", "RIC"}
    assert products["SAL"]["name"] == "Salt 1kg"  # updated rows keep the new values

    # Repeating it changes nothing more.
    again = await client.delete(f"/import/batches/{job}")
    assert again.json()["deleted"] == 0 and again.json()["kept"] == 1


async def test_a_unit_friday_doesnt_know_is_a_row_error(client, as_principal, principal):
    as_principal(replace(principal, role="admin"))
    r = await client.post("/import/product", json=batch([{"external_id": "1", "values": {"name": "A", "unit": "furlong"}}]))
    assert r.json()["inserted"] == 0 and "furlong" in r.json()["errors"][0]["message"]


async def test_opening_stock_counts_in_once_and_books_against_equity(client, as_principal, principal):
    as_principal(replace(principal, role="admin"))
    job = str(uuid.uuid4())
    await client.post("/import/product", json=batch([{"external_id": "P-1", "values": {"name": "Sugar", "sku": "SUG"}}], job))
    shop = (await client.post("/warehouses", json={"name": "Main shop", "code": "MAIN"})).json()
    rows = [
        {"external_id": "row-1", "values": {"product": "P-1", "warehouse": "main", "qty": "10", "cost_cents": "50"}},
        {"external_id": "row-2", "values": {"product": "nope", "qty": "1"}},
        {"external_id": "row-3", "values": {"product": "SUG", "warehouse": "Back room", "qty": "1"}},
    ]
    first = await client.post("/import/opening_stock", json=batch(rows, job))
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["inserted"] == 1
    assert sorted(e["external_id"] for e in body["errors"]) == ["row-2", "row-3"]
    # Friday Host retries the same batch: nothing is counted twice.
    again = await client.post("/import/opening_stock", json=batch(rows[:1], job))
    assert again.json() == {"inserted": 0, "updated": 1, "errors": []}

    sugar = (await products_by_sku(client))["SUG"]
    assert float(sugar["on_hand_qty"]) == 10
    assert sugar["cost_cents"] == 5000
    moves = (await client.get("/stock_moves")).json()
    assert [(m["warehouse_id"], float(m["qty_delta"])) for m in moves] == [(shop["id"], 10)]
    [event] = await stock_events(principal.org_id)
    assert event["value_cents"] == 50000 and event["opening"] is True and event["reason"] == "manual_adjustment"

    # Undo: the stock goes back out (booked against equity), then the product goes.
    undo = await client.delete(f"/import/batches/{job}")
    assert undo.json() == {"deleted": 2, "kept": 0, "removed": {"opening_stock": 1, "product": 1}, "kept_rows": []}
    assert (await products_by_sku(client)) == {}
    events = await stock_events(principal.org_id)
    assert [e["value_cents"] for e in events] == [50000, -50000]
    assert events[1]["opening"] is True


async def test_opening_stock_of_a_product_sold_since_is_kept(client, as_principal, principal):
    as_principal(replace(principal, role="admin"))
    await client.post("/import/product", json=batch([{"external_id": "P-1", "values": {"name": "Sugar", "sku": "SUG"}}]))
    job = str(uuid.uuid4())
    r = await client.post("/import/opening_stock", json=batch([{"external_id": "s", "values": {"product": "SUG", "qty": "5"}}], job))
    assert r.json()["inserted"] == 1
    sugar = (await products_by_sku(client))["SUG"]
    await client.post(f"/products/{sugar['id']}/adjust-stock", json={"delta": -2, "reason": "sale"})
    undo = await client.delete(f"/import/batches/{job}")
    assert undo.json() == {"deleted": 0, "kept": 1, "removed": {}, "kept_rows": [{"entity": "opening_stock", "external_id": "s", "reason": "kept, in use"}]}
    assert float((await products_by_sku(client))["SUG"]["on_hand_qty"]) == 3


async def test_only_admins_undo_and_only_their_own_business(client, as_principal, principal):
    from friday_common.testing import make_principal

    as_principal(replace(principal, role="admin"))
    job = str(uuid.uuid4())
    await client.post("/import/supplier", json=batch([{"external_id": "S-1", "values": {"name": "Bidco", "phone": "0712 345 678"}}], job))
    assert (await client.get("/suppliers")).json()[0]["phone"] == "+254712345678"
    as_principal(principal)  # a member
    assert (await client.delete(f"/import/batches/{job}")).status_code == 403
    as_principal(replace(principal, role="owner", via="guss"))
    assert (await client.delete(f"/import/batches/{job}")).status_code == 403
    as_principal(make_principal(role="owner"))  # another business
    assert (await client.delete(f"/import/batches/{job}")).json() == {"deleted": 0, "kept": 0, "removed": {}, "kept_rows": []}
    as_principal(replace(principal, role="owner"))
    assert (await client.delete(f"/import/batches/{job}")).json()["removed"] == {"supplier": 1}
