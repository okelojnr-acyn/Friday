"""Rent for the Properties app (app/leases.py)."""

import uuid
from datetime import date

from sqlalchemy import text

from app.leases import first_due
from friday_common.db import make_engine
from friday_common.settings import get_settings


def test_first_due():
    assert first_due(date(2026, 12, 1), 5) == date(2026, 12, 5)
    assert first_due(date(2026, 12, 10), 5) == date(2027, 1, 5)
    assert first_due(date(2026, 3, 31), 31) == date(2026, 4, 28)


def _event(principal, typ_payload):
    return {"id": str(uuid.uuid4()), "org_id": principal.org_id, "payload": typ_payload}


async def test_lease_started_bills_once_and_ended_stops_the_rent(client, kernel_auth_header, principal):
    lease_id = str(uuid.uuid4())
    started = {
        "lease_id": lease_id, "unit_title": "A2, Jacaranda Court", "tenant_name": "Wanjiru", "tenant_phone": "0712345678",
        "tenant_email": "w@example.com", "start_on": "2026-12-01", "rent_cents": 4_500_000, "deposit_cents": 9_000_000,
        "due_day": 5, "currency": "KES",
    }
    for _ in range(2):  # a resent event, and a second event for the same lease
        r = await client.post("/internal/webhooks/lease-started", headers=kernel_auth_header, json=_event(principal, started))
        assert r.status_code == 204, r.text

    bills = (await client.get("/invoices", params={"source": "properties"})).json()
    assert len(bills) == 2
    rent = next(b for b in bills if b["recurring_interval"] == "monthly")
    deposit = next(b for b in bills if not b["recurring_interval"])
    assert rent["status"] == "sent" and rent["source_ref"] == lease_id and rent["balance_cents"] == 4_500_000
    assert rent["due_at"].startswith("2026-12-05") and rent["next_recurrence_at"].startswith("2027-01-05")
    assert deposit["balance_cents"] == 9_000_000
    customers = (await client.get("/customers")).json()
    assert len(customers) == 1 and customers[0]["phone"] == "+254712345678"

    # The next month falls due: one more bill, sent, for the same lease.
    async with make_engine().begin() as conn:
        await conn.execute(text("SELECT set_config('app.current_org_id', :o, true)"), {"o": principal.org_id})
        invoices = f'"{get_settings().db_schema}".invoices'
        await conn.execute(
            text(f"UPDATE {invoices} SET next_recurrence_at = now() - interval '1 hour' WHERE id = :id"), {"id": rent["id"]}
        )
    due = _event(principal, {"invoice_id": rent["id"]})
    for _ in range(2):  # delivered twice: billed once
        assert (await client.post("/internal/webhooks/recurring-due", headers=kernel_auth_header, json=due)).status_code == 204
    bills = (await client.get("/invoices", params={"source": "properties"})).json()
    assert len(bills) == 3
    nxt = next(b for b in bills if b["id"] not in (rent["id"], deposit["id"]))
    assert nxt["status"] == "sent" and nxt["source_ref"] == lease_id and nxt["balance_cents"] == 4_500_000

    r = await client.post("/internal/webhooks/lease-ended", headers=kernel_auth_header,
                          json=_event(principal, {"lease_id": lease_id}))
    assert r.status_code == 204
    after = (await client.get(f"/invoices/{rent['id']}")).json()
    assert after["recurring_interval"] == "" and after["next_recurrence_at"] is None
    assert after["balance_cents"] == 4_500_000  # still owed
    # A schedule already queued finds nothing to bill.
    assert (await client.post("/internal/webhooks/recurring-due", headers=kernel_auth_header,
                              json=_event(principal, {"invoice_id": rent["id"]}))).status_code == 204
    assert len((await client.get("/invoices", params={"source": "properties"})).json()) == 3


async def test_other_invoices_are_not_rent(client, principal):
    await client.post("/invoices", json={"currency": "KES", "lines": [{"description": "x", "quantity": 1, "unit_price_cents": 100}]})
    assert (await client.get("/invoices", params={"source": "properties"})).json() == []
    assert len((await client.get("/invoices")).json()) == 1


async def test_a_sample_lease_never_bills_again(client, kernel_auth_header, principal):
    """Trial sample data: its rent template is marked 'sample' after the
    seed, and no later month bills from it (nothing untracked is made)."""
    lease_id = str(uuid.uuid4())
    started = {"lease_id": lease_id, "unit_title": "A1, Sunrise", "tenant_name": "Sample tenant", "start_on": "2026-12-01",
               "rent_cents": 3_500_000, "deposit_cents": 0, "due_day": 5, "currency": "KES"}
    assert (await client.post("/internal/webhooks/lease-started", headers=kernel_auth_header, json=_event(principal, started))).status_code == 204
    rent = next(b for b in (await client.get("/invoices", params={"source": "properties"})).json() if b["recurring_interval"])
    async with make_engine().begin() as conn:
        await conn.execute(text("SELECT set_config('app.current_org_id', :o, true)"), {"o": principal.org_id})
        await conn.execute(text(f"""UPDATE "{get_settings().db_schema}".invoices SET etims_status = 'sample',
            next_recurrence_at = now() - interval '1 hour' WHERE source_ref = :l"""), {"l": lease_id})
    due = _event(principal, {"invoice_id": rent["id"]})
    assert (await client.post("/internal/webhooks/recurring-due", headers=kernel_auth_header, json=due)).status_code == 204
    assert len([b for b in (await client.get("/invoices", params={"source": "properties"})).json() if b["source_ref"] == lease_id]) == 1
