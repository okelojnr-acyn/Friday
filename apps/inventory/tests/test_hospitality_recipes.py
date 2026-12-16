"""A paid restaurant bill's ingredients (apps/hospitality publishes
hospitality.ingredients.used in a till sale's shape, base units with
uom_factor 1) leave stock through the same webhook as a till sale."""

import uuid
from decimal import Decimal


async def test_recipe_ingredients_leave_stock_in_base_units(client, kernel_auth_header, principal):
    flour = (await client.post("/products", json={"name": "Maize flour", "price_cents": 21000, "on_hand_qty": 10})).json()
    oil = (await client.post("/products", json={"name": "Cooking oil", "price_cents": 30000, "on_hand_qty": 5})).json()
    body = {
        "id": str(uuid.uuid4()),
        "org_id": principal.org_id,
        "payload": {
            "invoice_number": "POS-20261216-HOSP01",
            "location_id": None,
            "lines": [
                {"product_id": flour["id"], "quantity": 0.3, "unit_cost_cents": 12000, "uom_factor": 1.0},
                {"product_id": oil["id"], "quantity": 0.06, "unit_cost_cents": 30000, "uom_factor": 1.0},
            ],
        },
    }
    for _ in range(2):  # a retry is applied once
        r = await client.post("/internal/webhooks/pos-sale", headers=kernel_auth_header, json=body)
        assert r.status_code == 204, r.text
    assert Decimal(str((await client.get(f"/products/{flour['id']}")).json()["on_hand_qty"])) == Decimal("9.7")
    assert Decimal(str((await client.get(f"/products/{oil['id']}")).json()["on_hand_qty"])) == Decimal("4.94")
