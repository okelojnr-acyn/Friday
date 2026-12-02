"""Landlord statements: rent collected, the agent's commission, repairs,
what's owed, and the payout booked once."""

import json
from datetime import UTC, datetime

from sqlalchemy import text

from friday_common.db import make_engine
from friday_common.settings import get_settings
from friday_common.testing import make_principal

MONTH = datetime.now(UTC).strftime("%Y-%m")


async def _outbox(event_type: str) -> list[dict]:
    async with make_engine().connect() as conn:
        rows = await conn.execute(
            text(f'SELECT payload FROM "{get_settings().db_schema}".event_outbox WHERE type = :t'), {"t": event_type}
        )
        return [p if isinstance(p, dict) else json.loads(p) for (p,) in rows]


async def _let(client, building, label, landlord, commission_bp, rent):
    r = await client.post("/units", json={"property_id": building["id"], "label": label, "rent_cents": rent,
                                          "landlord_name": landlord, "landlord_email": "ll@example.com",
                                          "commission_bp": commission_bp})
    assert r.status_code == 201, r.text
    unit = r.json()
    lease = (await client.post(f"/units/{unit['id']}/let", json={"tenant_name": "T " + label, "start_on": "2026-01-01"})).json()
    return unit, lease


async def test_statement_maths_and_one_payout(client, monkeypatch):
    building = (await client.post("/properties", json={"name": "Jacaranda Court"})).json()
    a1, l1 = await _let(client, building, "A1", "Mzee Kamau", 1000, 5_000_000)  # 10%
    a2, l2 = await _let(client, building, "A2", "Mzee Kamau", 750, 3_000_000)  # 7.5%
    b1, l3 = await _let(client, building, "B1", "Mama Njeri", 0, 2_000_000)
    await client.post("/units", json={"property_id": building["id"], "label": "C1"})  # no landlord: not on a statement
    assert a2["commission_bp"] == 750 and a1["landlord_email"] == "ll@example.com"

    # A done repair with a cost comes off; a new one, or a viewing, doesn't.
    fix = (await client.post("/requests", json={"kind": "repair", "unit_id": a1["id"], "name": "T A1", "note": "Tap"})).json()
    assert (await client.patch(f"/requests/{fix['id']}", json={"cost_cents": 250_000})).json()["cost_cents"] == 250_000
    await client.patch(f"/requests/{fix['id']}", json={"status": "done"})
    pending = (await client.post("/requests", json={"kind": "repair", "unit_id": a2["id"], "name": "T A2"})).json()
    await client.patch(f"/requests/{pending['id']}", json={"cost_cents": 99_999})
    viewing = (await client.post("/requests", json={"kind": "viewing", "unit_id": a2["id"], "name": "V"})).json()
    assert (await client.patch(f"/requests/{viewing['id']}", json={"cost_cents": 1})).status_code == 422

    collected = [{"lease_id": l1["id"], "cents": 5_000_000}, {"lease_id": l2["id"], "cents": 1_000_001}, {"lease_id": l3["id"], "cents": 0}]
    r = await client.post("/statements", json={"month": MONTH, "collected": collected})
    assert r.status_code == 200, r.text
    st = {s["landlord_name"]: s for s in r.json()}
    assert set(st) == {"Mzee Kamau", "Mama Njeri"}
    k = st["Mzee Kamau"]
    # 10% of 50,000.00 = 5,000.00; 7.5% of 10,000.01 = 750.00075 -> 750.00
    assert (k["collected_cents"], k["commission_cents"], k["repairs_cents"]) == (6_000_001, 500_000 + 75_000, 250_000)
    assert k["owed_cents"] == 6_000_001 - 575_000 - 250_000 and k["paid"] is None
    assert st["Mama Njeri"]["owed_cents"] == 0
    assert (await client.post("/statements", json={"month": "2026-13", "collected": []})).status_code == 422

    body = {"month": MONTH, "collected": collected, "landlord_name": "Mzee Kamau", "method": "mpesa"}
    assert (await client.post("/payouts", json={**body, "method": "gold"})).status_code == 422
    paid = await client.post("/payouts", json=body)
    assert paid.status_code == 201, paid.text
    assert paid.json()["paid"]["amount_cents"] == k["owed_cents"]
    assert (await client.post("/payouts", json=body)).status_code == 409, "once a month"
    assert any(e["amount_cents"] == k["owed_cents"] and e["method"] == "mpesa" for e in await _outbox("properties.landlord.paid"))
    assert (await client.post("/payouts", json={**body, "landlord_name": "Mama Njeri"})).status_code == 422, "nothing owed"
    assert (await client.post("/payouts", json={**body, "landlord_name": "Nobody"})).status_code == 404

    # Sending needs the business's email connected.
    async def no_resend(org_id, name):
        return {}

    monkeypatch.setattr("app.main.get_integration_config", no_resend)
    send = {"month": MONTH, "collected": collected, "landlord_name": "Mzee Kamau", "email": "ll@example.com"}
    assert (await client.post("/statements/send", json=send)).status_code == 409

    sent = []

    async def resend(org_id, name):
        return {"api_key": "k", "from_email": "agent@example.com"}

    async def fake_send(self, to, subject, html):
        sent.append((to, subject, html))
        return {}

    monkeypatch.setattr("app.main.get_integration_config", resend)
    monkeypatch.setattr("app.main.ResendProvider.send", fake_send)
    assert (await client.post("/statements/send", json=send)).status_code == 200
    assert sent and sent[0][0] == "ll@example.com" and "Owed to you" in sent[0][2] and "A1, Jacaranda Court" in sent[0][2]


async def test_statements_stay_in_their_business(client, as_principal):
    building = (await client.post("/properties", json={"name": "Elsewhere"})).json()
    await _let(client, building, "Z1", "Other Landlord", 1000, 1_000_000)
    as_principal(make_principal(role="admin"))
    assert (await client.post("/statements", json={"month": MONTH, "collected": []})).json() == []
