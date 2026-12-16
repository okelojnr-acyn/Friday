"""Money in and out that isn't a sale, bills, and closed periods (app/money.py)."""

from friday_common.testing import make_principal


async def _accounts(client):
    rows = (await client.get("/accounts")).json()
    return {a["code"]: a["id"] for a in rows}


async def _balances(client):
    return {a["code"]: a["balance_cents"] for a in (await client.get("/money/accounts")).json()}


async def _owner(as_principal, principal):
    as_principal(make_principal(org_id=principal.org_id, role="owner"))


async def test_owner_money_transfer_spend_and_receive_move_the_right_accounts(client, as_principal, principal):
    await _owner(as_principal, principal)
    acc = await _accounts(client)
    day = "2026-12-01"
    r = await client.post("/money/owner", json={"entry_date": day, "direction": "in", "account_id": acc["1030"], "amount_cents": 1_000_000})
    assert r.status_code == 201 and r.json()["status"] == "posted"
    await client.post("/money/transfer", json={"entry_date": day, "from_account": acc["1030"], "to_account": acc["1020"], "amount_cents": 200_000})
    # Rent from the bank: 116.00 with 16.00 VAT inside.
    rent = (await client.post("/accounts", json={"code": "6100", "name": "Rent", "type": "expense"})).json()
    s = await client.post("/money/spend", json={"entry_date": day, "paid_from": acc["1030"], "expense_account_id": rent["id"],
                                                 "amount_cents": 11_600, "vat_cents": 1_600, "payee": "Landlord"})
    assert s.status_code == 201
    await client.post("/money/receive", json={"entry_date": day, "paid_into": acc["1020"], "account_id": acc["4000"], "amount_cents": 5_000, "payer": "Old debtor"})
    await client.post("/money/owner", json={"entry_date": day, "direction": "out", "account_id": acc["1020"], "amount_cents": 3_000})
    b = await _balances(client)
    assert b["1030"] == 1_000_000 - 200_000 - 11_600
    assert b["1020"] == 200_000 + 5_000 - 3_000
    # Not a money account: refused.
    bad = await client.post("/money/transfer", json={"entry_date": day, "from_account": acc["1030"], "to_account": rent["id"], "amount_cents": 1})
    assert bad.status_code == 422
    bad = await client.post("/money/spend", json={"entry_date": day, "paid_from": acc["1030"], "expense_account_id": rent["id"], "amount_cents": 100, "vat_cents": 100})
    assert bad.status_code == 422


async def test_a_bill_is_owed_until_paid_in_parts(client, as_principal, principal):
    await _owner(as_principal, principal)
    acc = await _accounts(client)
    power = (await client.post("/accounts", json={"code": "6200", "name": "Power", "type": "expense"})).json()
    await client.post("/money/owner", json={"entry_date": "2026-12-01", "direction": "in", "account_id": acc["1010"], "amount_cents": 50_000})
    bill = (await client.post("/bills", json={"supplier": "KPLC", "reference": "INV-9", "bill_date": "2026-12-02", "due_date": "2026-12-20",
                                              "expense_account_id": power["id"], "amount_cents": 23_200, "vat_cents": 3_200})).json()
    assert bill["owed_cents"] == 23_200 and bill["status"] == "owed"
    assert [x["id"] for x in (await client.get("/bills", params={"owed": True})).json()] == [bill["id"]]
    part = await client.post(f"/bills/{bill['id']}/pay", json={"paid_on": "2026-12-05", "paid_from": acc["1010"], "amount_cents": 20_000})
    assert part.json()["owed_cents"] == 3_200
    assert (await client.post(f"/bills/{bill['id']}/pay", json={"paid_on": "2026-12-05", "paid_from": acc["1010"], "amount_cents": 9_999})).status_code == 422
    rest = await client.post(f"/bills/{bill['id']}/pay", json={"paid_on": "2026-12-06", "paid_from": acc["1010"]})
    assert rest.json()["status"] == "paid"
    assert (await client.post(f"/bills/{bill['id']}/pay", json={"paid_on": "2026-12-06", "paid_from": acc["1010"]})).status_code == 409
    assert (await _balances(client))["1010"] == 50_000 - 23_200
    # Accounts payable is back to zero once the bill is paid.
    ledger = (await client.get(f"/accounts/{acc['2000']}/ledger")).json()
    assert sum(x["debit_cents"] - x["credit_cents"] for x in ledger) == 0 and len(ledger) == 3


async def test_a_closed_period_takes_no_new_entries(client, as_principal, principal):
    await _owner(as_principal, principal)
    acc = await _accounts(client)
    p = (await client.post("/fiscal_periods", json={"name": "Nov 2026", "start_date": "2026-11-01", "end_date": "2026-11-30", "status": "open"})).json()
    assert (await client.patch(f"/fiscal_periods/{p['id']}/status", json={"status": "closed"})).json()["status"] == "closed"
    late = await client.post("/money/owner", json={"entry_date": "2026-11-15", "direction": "in", "account_id": acc["1010"], "amount_cents": 100})
    assert late.status_code == 409 and "Nov 2026" in late.json().get("detail", late.text)
    typed = await client.post("/journal_entries", json={"entry_date": "2026-11-15", "memo": "late", "lines": [
        {"account_id": acc["1010"], "debit_cents": 100, "credit_cents": 0}, {"account_id": acc["3000"], "debit_cents": 0, "credit_cents": 100}]})
    assert typed.status_code == 409
    # An admin can't reopen it; the owner can.
    as_principal(make_principal(org_id=principal.org_id, role="admin"))
    assert (await client.patch(f"/fiscal_periods/{p['id']}/status", json={"status": "open"})).status_code == 403
    await _owner(as_principal, principal)
    assert (await client.patch(f"/fiscal_periods/{p['id']}/status", json={"status": "open"})).json()["status"] == "open"
