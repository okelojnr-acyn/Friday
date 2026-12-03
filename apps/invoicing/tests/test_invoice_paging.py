"""Invoices in pages (R2): newest first, no gaps or repeats, one business only."""

from friday_common.testing import make_principal


async def test_invoices_page_newest_first_with_no_gaps_or_repeats(client, as_principal):
    customer = (await client.post("/customers", json={"name": "Jane"})).json()
    for i in range(7):
        r = await client.post("/invoices", json={"customer_id": customer["id"], "lines": [{"description": f"x{i}", "unit_price_cents": 100}]})
        assert r.status_code == 201
    everything = (await client.get("/invoices")).json()
    assert len(everything) == 7
    assert (await client.get("/invoices", params={"limit": 0})).json() == everything, "limit=0 is the old list"
    seen, after = [], None
    while True:
        page = (await client.get("/invoices", params={"limit": 3, **({"after": after} if after else {})})).json()
        seen += page
        if len(page) < 3:
            break
        after = page[-1]["id"]
    assert [i["id"] for i in seen] == [i["id"] for i in everything]
    stamps = [i["created_at"] for i in seen]
    assert stamps == sorted(stamps, reverse=True)
    assert (await client.get("/invoices", params={"limit": 501})).status_code == 422

    as_principal(make_principal(role="admin"))
    assert (await client.get("/invoices", params={"limit": 3})).json() == []
    assert (await client.get("/invoices", params={"limit": 3, "after": everything[0]["id"]})).json() == []
