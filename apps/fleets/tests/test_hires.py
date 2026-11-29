"""Hire out / Back / Book (docs/PROPERTIES-AND-HIRE-PLAN.md section 2)."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

from friday_common.db import get_org_session
from friday_common.testing import make_principal
from sqlalchemy import select

from app.models import Hire


def _at(minutes: int) -> str:
    return (datetime.now(UTC) + timedelta(minutes=minutes)).isoformat()


async def _jetski(client, **extra):
    r = await client.post("/vehicles", json={"name": "Jetski 1", "kind": "jetski", "odometer": 120, **extra})
    assert r.status_code == 201, r.text
    return r.json()


def _hire(vehicle, **extra):
    return {"vehicle_id": vehicle["id"], "customer_name": "Amina", "customer_phone": "0712345678",
            "due_back_at": _at(60), "deposit_cents": 200_000, "terms_accepted": True, **extra}


async def test_vehicle_kind(client):
    assert (await client.post("/vehicles", json={"name": "Bike"})).json()["kind"] == "car"
    assert (await client.post("/vehicles", json={"name": "Bike", "kind": "bus"})).status_code == 422


async def test_terms_must_be_accepted(client):
    ski = await _jetski(client)
    r = await client.post("/hires", json=_hire(ski, terms_accepted=False))
    assert r.status_code == 422 and "terms" in r.text
    # A naive time is refused, not guessed.
    assert (await client.post("/hires", json=_hire(ski, due_back_at="2030-01-01T10:00:00"))).status_code == 422


async def test_hire_out_then_back_moves_the_hours_on(client):
    ski = await _jetski(client)
    r = await client.post("/hires", json=_hire(ski))
    assert r.status_code == 201, r.text
    hire = r.json()
    assert (hire["status"], hire["meter_out"]) == ("out", 120)

    # Out: no second hire, now or overlapping later.
    assert (await client.post("/hires", json=_hire(ski))).status_code == 409
    assert (await client.post("/hires", json=_hire(ski, out_at=_at(30), due_back_at=_at(90)))).status_code == 409
    # A booking after it's due back is fine.
    later = await client.post("/hires", json=_hire(ski, out_at=_at(120), due_back_at=_at(180)))
    assert later.status_code == 201 and later.json()["status"] == "booked"

    assert (await client.post(f"/hires/{hire['id']}/return", json={"meter_back": 100})).status_code == 422
    back = await client.post(f"/hires/{hire['id']}/return", json={"meter_back": 122, "deposit_returned": True})
    assert back.status_code == 200, back.text
    assert (back.json()["status"], back.json()["meter_back"], back.json()["deposit_returned"]) == ("returned", 122, True)
    assert back.json()["returned_at"]
    assert (await client.get(f"/vehicles/{ski['id']}")).json()["odometer"] == 122
    assert (await client.post(f"/hires/{hire['id']}/return", json={})).status_code == 409  # already back

    # History is newest first; the board lists only what's out or booked.
    history = (await client.get(f"/hires?vehicle_id={ski['id']}")).json()
    assert [h["status"] for h in history] == ["booked", "returned"]
    assert [h["id"] for h in (await client.get("/hires?open=true")).json() if h["vehicle_id"] == ski["id"]] == [
        later.json()["id"]
    ]


async def test_booking_blocks_its_time_and_cancel_frees_it(client):
    ski = await _jetski(client)
    booked = (await client.post("/hires", json=_hire(ski, out_at=_at(60), due_back_at=_at(120)))).json()
    # Hiring out now until after the booking starts clashes; until before it doesn't.
    assert (await client.post("/hires", json=_hire(ski, due_back_at=_at(90)))).status_code == 409
    now_hire = await client.post("/hires", json=_hire(ski, due_back_at=_at(30)))
    assert now_hire.status_code == 201
    await client.post(f"/hires/{now_hire.json()['id']}/return", json={})

    # The booked customer comes early: it goes out now.
    out = await client.post(f"/hires/{booked['id']}/out")
    assert out.status_code == 200 and out.json()["status"] == "out"
    assert (await client.post(f"/hires/{booked['id']}/cancel")).status_code == 409  # out, not a booking

    other = (await client.post("/hires", json=_hire(ski, out_at=_at(300), due_back_at=_at(360)))).json()
    assert (await client.post(f"/hires/{other['id']}/cancel")).json()["status"] == "cancelled"
    assert (await client.post("/hires", json=_hire(ski, out_at=_at(300), due_back_at=_at(360)))).status_code == 201


async def test_in_repair_cannot_go_out(client):
    ski = await _jetski(client, status="maintenance")
    r = await client.post("/hires", json=_hire(ski))
    assert r.status_code == 409 and "in repair" in r.text


async def test_two_hires_at_once_only_one_wins(client):
    ski = await _jetski(client)
    a, b = await asyncio.gather(
        client.post("/hires", json=_hire(ski, customer_name="A")),
        client.post("/hires", json=_hire(ski, customer_name="B")),
    )
    assert sorted([a.status_code, b.status_code]) == [201, 409], (a.text, b.text)


async def test_other_businesses_never_see_or_touch_a_hire(client, as_principal, principal):
    ski = await _jetski(client)
    hire = (await client.post("/hires", json=_hire(ski))).json()

    stranger = make_principal(role="admin")
    as_principal(stranger)
    assert (await client.get("/hires")).json() == []
    assert (await client.post("/hires", json=_hire(ski))).status_code == 404
    assert (await client.post(f"/hires/{hire['id']}/return", json={})).status_code == 404
    # Row-level security itself: no filter at all, and still nothing of theirs.
    async for session in get_org_session(stranger):
        assert (await session.execute(select(Hire))).scalars().all() == []
    async for session in get_org_session(principal):
        assert [h.id for h in (await session.execute(select(Hire))).scalars().all()] == [uuid.UUID(hire["id"])]
