"""Till jobs (devices round, step 5): Guss asks the shop's till to print or
open its drawer; the till picks the job up once and reports back."""

from dataclasses import replace


async def make_registers(client, as_principal, principal, *names):
    as_principal(replace(principal, role="admin"))
    ids = []
    for n in names:
        r = await client.post("/pos/registers", json={"name": n, "location_name": "Westlands"})
        assert r.status_code == 201, r.text
        ids.append(r.json()["id"])
    as_principal(principal)
    return ids


async def test_a_till_picks_up_its_job_once(client, as_principal, principal):
    till, other = await make_registers(client, as_principal, principal, "Front", "Back")
    r = await client.post("/pos/jobs", json={"kind": "print_receipt", "number": "POS-12", "register_id": till})
    assert r.status_code == 201, r.text
    assert r.json()["register"] == "Front"

    jobs = (await client.get(f"/pos/registers/{till}/jobs")).json()
    assert [(j["kind"], j["payload"]["number"]) for j in jobs] == [("print_receipt", "POS-12")]
    assert (await client.get(f"/pos/registers/{other}/jobs")).json() == []  # not the other till's

    done = await client.post(f"/pos/jobs/{jobs[0]['id']}/done", json={"ok": True})
    assert done.status_code == 204
    assert (await client.get(f"/pos/registers/{till}/jobs")).json() == []


async def test_a_job_needs_something_to_do(client, as_principal, principal):
    (till,) = await make_registers(client, as_principal, principal, "Front")
    assert (await client.post("/pos/jobs", json={"kind": "print_receipt", "register_id": till})).status_code == 422
    assert (await client.post("/pos/jobs", json={"kind": "print_text", "text": " ", "register_id": till})).status_code == 422


async def test_only_a_manager_opens_the_drawer_from_afar(client, as_principal, principal):
    (till,) = await make_registers(client, as_principal, principal, "Front")
    as_principal(replace(principal, role="member"))
    r = await client.post("/pos/jobs", json={"kind": "open_drawer", "register_id": till})
    assert r.status_code == 403
    as_principal(principal)
    assert (await client.post("/pos/jobs", json={"kind": "open_drawer", "register_id": till})).status_code == 201
