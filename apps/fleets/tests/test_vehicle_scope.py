"""Role audit 2026-12-03: a driver or attendant sees their machine and
their store's, not the whole fleet; a branch manager keeps to their store."""

import uuid
from dataclasses import replace

WEST, EAST = str(uuid.uuid4()), str(uuid.uuid4())


async def test_drivers_and_attendants_see_theirs(client, as_principal, principal):
    admin = replace(principal, role="admin")
    as_principal(admin)
    mk = lambda **kw: client.post("/vehicles", json={"name": kw.pop("name"), **kw})  # noqa: E731
    west = (await mk(name="Jetski W", kind="jetski", location_id=WEST)).json()
    east = (await mk(name="Jetski E", kind="jetski", location_id=EAST)).json()
    van = (await mk(name="Van", driver_email="Otieno@X.test")).json()
    other = (await mk(name="Truck", driver_email="someone@x.test")).json()
    pool = (await mk(name="Bike")).json()
    assert van["driver_email"] == "otieno@x.test"

    attendant = replace(principal, user_id="u-o", email="otieno@x.test", role="member", perms=("logistics",), locs=(WEST,))
    as_principal(attendant)
    seen = {v["name"] for v in (await client.get("/vehicles")).json()}
    assert seen == {"Jetski W", "Van", "Bike"}
    assert (await client.get(f"/vehicles/{east['id']}")).status_code == 404
    assert (await client.get(f"/vehicles/{other['id']}")).status_code == 404
    assert (await client.post("/fuel_logs", json={"vehicle_id": east["id"], "quantity": 5, "cost_cents": 100, "fill_date": "2026-12-03"})).status_code == 404
    assert (await client.patch(f"/vehicles/{west['id']}", json={"name": "Mine now"})).status_code == 403

    manager = replace(principal, role="branch_manager", locs=(WEST,))
    as_principal(manager)
    assert {v["name"] for v in (await client.get("/vehicles")).json()} == {"Jetski W", "Van", "Truck", "Bike"}
    assert (await client.patch(f"/vehicles/{east['id']}", json={"name": "x"})).status_code == 404
    assert (await mk(name="Boat", location_id=EAST)).status_code == 403
    assert pool["location_id"] is None
