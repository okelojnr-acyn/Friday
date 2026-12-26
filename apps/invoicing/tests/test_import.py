"""Importing customers (plan 2.4); the shared behaviour is tested in
apps/inventory/tests/test_import.py."""

from dataclasses import replace


async def test_customers_import_and_reimport(client, as_principal, principal):
    as_principal(replace(principal, role="admin"))
    rows = [{"external_id": "C-9", "values": {"name": "Mama Mboga", "email": "MAMA@Example.com", "payment_terms_days": "14"}}]
    first = await client.post("/import/customer", json={"source": "old-crm", "rows": rows})
    assert first.json() == {"inserted": 1, "updated": 0, "errors": []}
    again = await client.post("/import/customer", json={"source": "old-crm", "rows": rows})
    assert again.json() == {"inserted": 0, "updated": 1, "errors": []}
    customers = (await client.get("/customers")).json()
    assert len(customers) == 1
    assert customers[0]["email"] == "mama@example.com"
    assert customers[0]["payment_terms_days"] == 14


async def test_customer_phones_come_in_as_e164_in_the_business_country(client, as_principal, principal, monkeypatch):
    as_principal(replace(principal, role="admin"))
    rows = [
        {"external_id": "1", "values": {"name": "Wanjiru", "phone": "0712 345 678"}},
        {"external_id": "2", "values": {"name": "Otieno", "phone": "254733000111"}},
        {"external_id": "3", "values": {"name": "Nobody", "phone": "12"}},
        {"external_id": "4", "values": {"name": "No phone", "phone": ""}},
    ]
    r = await client.post("/import/customer", json={"source": "old", "rows": rows})
    assert r.json()["inserted"] == 3
    assert [e["external_id"] for e in r.json()["errors"]] == ["3"]
    phones = {c["name"]: c["phone"] for c in (await client.get("/customers")).json()}
    assert phones == {"Wanjiru": "+254712345678", "Otieno": "+254733000111", "No phone": ""}

    # A business in Uganda: a local number is a Ugandan one.
    class Kampala:  # stands in for ZoneInfo("Africa/Kampala"): no tzdata needed
        def __str__(self):
            return "Africa/Kampala"

    async def kampala(_org):
        return Kampala()

    monkeypatch.setattr("friday_common.phone.business_tz", kampala)
    row = {"external_id": "5", "values": {"name": "Nakato", "phone": "0772 123456"}}
    assert (await client.post("/import/customer", json={"source": "old", "rows": [row]})).json()["inserted"] == 1
    phones = {c["name"]: c["phone"] for c in (await client.get("/customers")).json()}
    assert phones["Nakato"] == "+256772123456"


async def test_undo_keeps_an_invoiced_customer(client, as_principal, principal):
    import uuid

    as_principal(replace(principal, role="admin"))
    job = str(uuid.uuid4())
    rows = [{"external_id": "A", "values": {"name": "Asha"}}, {"external_id": "B", "values": {"name": "Baraka"}}]
    assert (await client.post("/import/customer", json={"source": "old", "rows": rows, "batch_id": job})).json()["inserted"] == 2
    baraka = next(c for c in (await client.get("/customers")).json() if c["name"] == "Baraka")
    await client.post("/invoices", json={"customer_id": baraka["id"], "lines": [{"description": "x", "unit_price_cents": 100}]})
    undo = (await client.delete(f"/import/batches/{job}")).json()
    assert undo == {"deleted": 1, "kept": 1, "removed": {"customer": 1}, "kept_rows": [{"entity": "customer", "external_id": "B", "reason": "kept, in use"}]}
    assert [c["name"] for c in (await client.get("/customers")).json()] == ["Baraka"]


async def test_customer_targets_include_phone(client, as_principal, principal):
    as_principal(replace(principal, role="admin"))
    [target] = (await client.get("/import/targets")).json()
    assert {"name": "phone", "label": "Phone", "kind": "phone", "required": False} in target["fields"]
    assert target["dry_run"] is True


async def test_dry_run_reports_counts_and_writes_nothing(client, as_principal, principal):
    as_principal(replace(principal, role="admin"))
    rows = [
        {"external_id": "C-1", "values": {"name": "Mama Mboga"}},
        {"external_id": "C-2", "values": {"name": ""}},
    ]
    dry = await client.post("/import/customer", json={"source": "old-crm", "rows": rows, "dry_run": True})
    assert dry.json() == {
        "inserted": 1,
        "updated": 0,
        "errors": [{"external_id": "C-2", "message": "Name is empty"}],
    }
    assert (await client.get("/customers")).json() == []

    real = await client.post("/import/customer", json={"source": "old-crm", "rows": rows})
    assert real.json()["inserted"] == 1
    again = await client.post(
        "/import/customer", json={"source": "old-crm", "rows": rows[:1], "dry_run": True}
    )
    assert again.json() == {"inserted": 0, "updated": 1, "errors": []}
    assert [c["name"] for c in (await client.get("/customers")).json()] == ["Mama Mboga"]
