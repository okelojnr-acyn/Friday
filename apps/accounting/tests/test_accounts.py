async def test_list_accounts_lazily_seeds_default_chart_of_accounts(client):
    resp = await client.get("/accounts")
    assert resp.status_code == 200
    codes = {a["code"] for a in resp.json()}
    assert codes == {"1010", "1020", "1030", "1040", "1050", "1200", "1210", "1400", "1500", "2000", "2150", "2200", "2310", "2320", "2330", "2340", "3000", "3100", "4000", "4900", "5000", "5100", "5200", "6000", "6010", "6900"}


async def test_listing_accounts_twice_does_not_duplicate_defaults(client):
    await client.get("/accounts")
    resp = await client.get("/accounts")
    codes = [a["code"] for a in resp.json()]
    assert len(codes) == len(set(codes))


async def test_create_account_rejects_unknown_type(client):
    resp = await client.post("/accounts", json={"code": "9999", "name": "Bogus", "type": "nonsense"})
    assert resp.status_code == 422


async def test_create_account(client):
    resp = await client.post("/accounts", json={"code": "7000", "name": "Marketing Expense", "type": "expense"})
    assert resp.status_code == 201
    assert resp.json()["code"] == "7000"


async def test_org_isolation_on_accounts(client, as_principal, principal):
    """Each org lazily gets its own default Chart of Accounts -- GET
    /accounts for a second org must never return the first org's rows,
    even though both orgs end up with the same set of codes."""
    from friday_common.testing import make_principal

    first_org_accounts = (await client.get("/accounts")).json()
    first_org_ids = {a["id"] for a in first_org_accounts}

    as_principal(make_principal(role="admin"))
    second_org_accounts = (await client.get("/accounts")).json()
    second_org_ids = {a["id"] for a in second_org_accounts}

    assert {a["code"] for a in second_org_accounts} == {a["code"] for a in first_org_accounts}
    assert first_org_ids.isdisjoint(second_org_ids)
