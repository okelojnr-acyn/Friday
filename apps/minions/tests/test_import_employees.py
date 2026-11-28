"""Staff brought in by an import (Friday Host import jobs): no Friday
login is made, phones come in as E.164, email is optional, undo keeps
anyone paid or signed in since."""

import uuid

from friday_common.testing import make_principal


def _admin(as_principal, principal):
    as_principal(make_principal(org_id=principal.org_id, role="admin"))


async def test_staff_import_without_logins(client, as_principal, principal):
    _admin(as_principal, principal)
    job = str(uuid.uuid4())
    rows = [
        {"external_id": "E1", "values": {"name": "Akinyi", "phone": "0712 345 678", "job_title": "Cashier", "pay_rate_cents": "25,000", "pay_frequency": "Monthly"}},
        {"external_id": "E2", "values": {"name": "Kamau", "phone": "+254 733 000 111", "job_title": "Storekeeper"}},
        {"external_id": "E3", "values": {"name": "Bad pay", "pay_frequency": "daily"}},
        {"external_id": "E4", "values": {"name": "Has email", "email": "Mo@Shop.example", "kra_pin": "a012345678z", "id_number": "12345678"}},
    ]
    r = await client.post("/import/employee", json={"source": "staff.xlsx", "rows": rows, "batch_id": job})
    assert r.status_code == 200, r.text
    assert r.json()["inserted"] == 3
    assert [e["external_id"] for e in r.json()["errors"]] == ["E3"]

    staff = {e["name"]: e for e in (await client.get("/employees")).json()}
    assert set(staff) == {"Akinyi", "Kamau", "Has email"}
    assert all(e["user_id"] == "" for e in staff.values())
    assert staff["Akinyi"]["phone"] == "+254712345678"
    assert staff["Akinyi"]["job_title"] == "Cashier"
    assert staff["Akinyi"]["pay_rate_cents"] == 2500000
    assert staff["Akinyi"]["email"] == staff["Kamau"]["email"] == ""
    assert staff["Has email"]["email"] == "mo@shop.example"
    assert staff["Has email"]["kra_pin"] == "A012345678Z"
    assert staff["Has email"]["national_id"] == "12345678"

    # Someone added by hand without an email doesn't clash with them.
    assert (await client.post("/employees", json={"name": "Walk-in", "email": ""})).status_code == 201

    # Mo signs in to Friday and claims the row: undo keeps it.
    as_principal(make_principal(org_id=principal.org_id, email="mo@shop.example"))
    assert (await client.get("/me/wallet")).status_code == 200
    _admin(as_principal, principal)
    undo = (await client.delete(f"/import/batches/{job}")).json()
    assert undo == {"deleted": 2, "kept": 1, "removed": {"employee": 2}, "kept_rows": [{"entity": "employee", "external_id": "E4", "reason": "kept, in use"}]}
    assert {e["name"] for e in (await client.get("/employees")).json()} == {"Has email", "Walk-in"}


async def test_a_login_without_an_email_claims_no_imported_staff(client, as_principal, principal):
    _admin(as_principal, principal)
    await client.post("/import/employee", json={"source": "s", "rows": [{"external_id": "E1", "values": {"name": "Akinyi"}}]})
    as_principal(make_principal(org_id=principal.org_id, email=""))
    assert (await client.get("/me/wallet")).status_code == 404
    _admin(as_principal, principal)
    assert [e["user_id"] for e in (await client.get("/employees")).json()] == [""]


async def test_employee_target_is_listed(client, as_principal, principal):
    _admin(as_principal, principal)
    [target] = (await client.get("/import/targets")).json()
    assert target["entity"] == "employee"
    names = {f["name"]: f for f in target["fields"]}
    assert names["name"]["required"] is True
    assert names["phone"]["kind"] == "phone" and names["pay_rate_cents"]["kind"] == "cents"
