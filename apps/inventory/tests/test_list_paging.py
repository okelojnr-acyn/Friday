"""Stock moves in pages (R2) and the online-orders badge's status filter (R3)."""

from friday_common.testing import make_principal


async def test_stock_moves_page_newest_first_with_no_gaps_or_repeats(client, as_principal):
    # One bulk add writes its moves together, so created_at can tie: the id breaks it.
    rows = [{"name": f"Item {i}", "price_cents": 100, "on_hand_qty": 1} for i in range(7)]
    assert (await client.post("/products/bulk", json={"products": rows})).status_code == 201
    everything = (await client.get("/stock_moves")).json()
    assert len(everything) == 7
    assert (await client.get("/stock_moves", params={"limit": 0})).json() == everything, "limit=0 is the old list"
    seen, after = [], None
    while True:
        page = (await client.get("/stock_moves", params={"limit": 3, **({"after": after} if after else {})})).json()
        seen += page
        if len(page) < 3:
            break
        after = page[-1]["id"]
    assert [m["id"] for m in seen] == [m["id"] for m in everything]
    stamps = [m["created_at"] for m in seen]
    assert stamps == sorted(stamps, reverse=True)

    as_principal(make_principal(role="admin"))
    assert (await client.get("/stock_moves", params={"limit": 3})).json() == []
    assert (await client.get("/stock_moves", params={"limit": 3, "after": everything[0]["id"]})).json() == []
