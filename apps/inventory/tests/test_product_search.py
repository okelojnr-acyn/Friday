"""Products at scale, step 1: search, pages, scan lookup, changes since."""


async def _make(client, name, **kw):
    r = await client.post("/products", json={"name": name, "price_cents": 100, **kw})
    assert r.status_code == 201, r.text
    return r.json()


async def test_search_pages_code_and_changes(client):
    rice = await _make(client, "Rice 2kg", sku="RICE2", barcode="6001")
    await _make(client, "Brown rice")
    await _make(client, "Sugar 50%_off")
    names = [p["name"] for p in (await client.get("/products", params={"q": "rice"})).json()]
    assert names == ["Rice 2kg", "Brown rice"]  # starts-with first
    assert [p["name"] for p in (await client.get("/products", params={"q": "%"})).json()] == ["Sugar 50%_off"]
    assert (await client.get("/products", params={"q": "6001"})).json()[0]["id"] == rice["id"]
    page1 = (await client.get("/products", params={"limit": 2})).json()
    page2 = (await client.get("/products", params={"limit": 2, "after": page1[-1]["id"]})).json()
    assert [p["name"] for p in page1 + page2] == ["Brown rice", "Rice 2kg", "Sugar 50%_off"]
    assert (await client.get("/products/by-code/6001")).json()["id"] == rice["id"]
    assert (await client.get("/products/by-code/RICE2")).json()["id"] == rice["id"]
    assert (await client.get("/products/by-code/nope")).status_code == 404
    first = (await client.get("/products/changes")).json()
    assert first["total"] == 3 and len(first["products"]) == 3
    await client.patch(f"/products/{rice['id']}", json={"price_cents": 250})
    nxt = first["next"]
    later = (await client.get("/products/changes", params=nxt)).json()
    assert [p["id"] for p in later["products"]] == [rice["id"]]
