"""Hire bookings from the website: what's for hire, what's free, and a
request that staff Confirm (the overlap check decides) or Decline."""

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from friday_common.db import make_engine
from friday_common.settings import get_settings
from friday_common.testing import make_principal
from sqlalchemy import text


def _at(minutes: int) -> str:
    return (datetime.now(UTC) + timedelta(minutes=minutes)).isoformat()


async def _outbox(event_type: str) -> list[dict]:
    async with make_engine().connect() as conn:
        rows = await conn.execute(
            text(f'SELECT payload FROM "{get_settings().db_schema}".event_outbox WHERE type = :t'), {"t": event_type}
        )
        return [p if isinstance(p, dict) else json.loads(p) for (p,) in rows]


async def _skis(client, n=2):
    out = []
    for i in range(n):
        r = await client.post("/vehicles", json={"name": f"Ski {i + 1}", "kind": "jetski"})
        assert r.status_code == 201, r.text
        out.append(r.json())
    return out


def _req(**extra):
    return {"kind": "jetski", "from": _at(120), "to": _at(180), "people": 2, "name": "Amina", "phone": "0711",
            "terms_accepted": True, **extra}


async def test_rentals_and_availability_follow_the_hire_rule(client, principal, as_principal):
    ski1, ski2 = await _skis(client)
    repair = (await client.post("/vehicles", json={"name": "Ski 3", "kind": "jetski", "status": "maintenance"})).json()
    await client.post("/vehicles", json={"name": "Boat", "kind": "boat"})
    # Ski 1 is booked 2h-3h from now.
    booked = await client.post("/hires", json={"vehicle_id": ski1["id"], "customer_name": "Baraka", "out_at": _at(120),
                                               "due_back_at": _at(180), "terms_accepted": True})
    assert booked.status_code == 201, booked.text

    as_principal(replace(principal, role="shop", via="shop"))
    kinds = (await client.get("/shop/rentals")).json()
    assert {"kind": "jetski", "label": "Jet ski", "count": 2} in kinds  # the one in repair isn't counted
    assert {"kind": "boat", "label": "Boat", "count": 1} in kinds

    async def free(start, end):
        r = await client.get("/shop/rentals/availability", params={"kind": "jetski", "from": start, "to": end})
        assert r.status_code == 200, r.text
        return r.json()["free"]

    assert await free(_at(150), _at(160)) == 1  # inside the booking
    assert await free(_at(60), _at(121)) == 1  # overlaps its start
    assert await free(_at(180), _at(240)) == 2  # starts as it ends
    assert await free(_at(10), _at(60)) == 2
    bad = await client.get("/shop/rentals/availability", params={"kind": "jetski", "from": _at(60), "to": _at(10)})
    assert bad.status_code == 422
    # Staff routes don't answer a shop token, nor the shop routes staff.
    assert (await client.get("/hire_requests")).status_code == 403
    as_principal(principal)
    assert (await client.get("/shop/rentals")).status_code == 403
    assert repair["status"] == "maintenance" and ski2


async def test_request_then_confirm_books_through_the_overlap_check(client, principal, as_principal):
    ski1, ski2 = await _skis(client)
    as_principal(replace(principal, role="shop", via="shop"))
    assert (await client.post("/shop/hire-requests", json=_req(terms_accepted=False))).status_code == 422
    assert (await client.post("/shop/hire-requests", json=_req(phone=""))).status_code == 422
    assert (await client.post("/shop/hire-requests", json=_req(kind="boat"))).status_code == 404
    assert (await client.post("/shop/hire-requests", json=_req(**{"from": _at(-60)}))).status_code == 422
    r = await client.post("/shop/hire-requests", json=_req())
    assert r.status_code == 201, r.text
    req = r.json()
    assert req["number"].startswith("H") and set(req) == {"id", "number"}
    assert any(e["request_id"] == req["id"] and e["name"] == "Amina" for e in await _outbox("fleets.hire.requested"))
    second = (await client.post("/shop/hire-requests", json=_req(name="Otieno"))).json()

    as_principal(principal)
    listed = (await client.get("/hire_requests")).json()
    mine = next(x for x in listed if x["id"] == req["id"])
    assert (mine["status"], mine["people"], mine["kind"]) == ("new", 2, "jetski")

    # Ski 1 is already out over that time: Confirm on it is refused, the request stays new.
    out = await client.post("/hires", json={"vehicle_id": ski1["id"], "customer_name": "Walk-in", "due_back_at": _at(200),
                                            "terms_accepted": True})
    assert out.status_code == 201
    book = {"customer_name": "Amina", "customer_phone": "0711", "out_at": mine["from_at"], "due_back_at": mine["to_at"],
            "terms_accepted": True, "request_id": req["id"]}
    assert (await client.post("/hires", json={**book, "vehicle_id": ski1["id"]})).status_code == 409
    assert next(x for x in (await client.get("/hire_requests")).json() if x["id"] == req["id"])["status"] == "new"

    ok = await client.post("/hires", json={**book, "vehicle_id": ski2["id"]})
    assert ok.status_code == 201, ok.text
    assert ok.json()["status"] == "booked"
    assert req["id"] not in [x["id"] for x in (await client.get("/hire_requests")).json()]
    # Confirmed once: a second Confirm is refused.
    assert (await client.post("/hires", json={**book, "vehicle_id": ski2["id"], "out_at": _at(300), "due_back_at": _at(360)})).status_code == 409

    assert (await client.post(f"/hire_requests/{second['id']}/decline")).json()["status"] == "declined"
    assert (await client.post(f"/hire_requests/{second['id']}/decline")).status_code == 409


async def test_requests_stay_in_their_business(client, principal, as_principal):
    await _skis(client, 1)
    as_principal(replace(principal, role="shop", via="shop"))
    req = (await client.post("/shop/hire-requests", json=_req())).json()

    other = make_principal(role="admin")
    as_principal(replace(other, role="shop", via="shop"))
    assert (await client.get("/shop/rentals")).json() == []
    assert (await client.post("/shop/hire-requests", json=_req())).status_code == 404
    as_principal(other)
    assert (await client.get("/hire_requests")).json() == []
    assert (await client.post(f"/hire_requests/{req['id']}/decline")).status_code == 404
