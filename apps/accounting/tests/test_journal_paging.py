"""The journal list in pages (R2) and the rail badge's status filter (R3)."""

from friday_common.testing import make_principal


async def _entry(client, day: str) -> dict:
    accounts = (await client.get("/accounts")).json()
    cash, revenue = (next(a["id"] for a in accounts if a["code"] == c) for c in ("1010", "4000"))
    lines = [{"account_id": cash, "debit_cents": 100}, {"account_id": revenue, "credit_cents": 100}]
    r = await client.post("/journal_entries", json={"entry_date": day, "lines": lines})
    assert r.status_code == 201
    return r.json()


async def _all_pages(client, size: int) -> list[dict]:
    seen, after = [], None
    while True:
        page = (await client.get("/journal_entries", params={"limit": size, **({"after": after} if after else {})})).json()
        seen += page
        if len(page) < size:
            return seen
        after = page[-1]["id"]


async def test_pages_are_newest_first_with_no_gaps_or_repeats(client, as_principal):
    # Same-day entries tie on the date, so the id breaks the tie.
    ids = [(await _entry(client, d))["id"] for d in ["2026-01-15"] * 4 + ["2026-01-16"] * 3]
    everything = (await client.get("/journal_entries")).json()
    assert (await client.get("/journal_entries", params={"limit": 0})).json() == everything, "limit=0 is the old list"
    paged = await _all_pages(client, 3)
    assert [e["id"] for e in paged] == [e["id"] for e in everything]
    assert sorted(e["id"] for e in paged) == sorted(ids)
    days = [e["entry_date"] for e in paged]
    assert days == sorted(days, reverse=True)

    as_principal(make_principal(role="admin"))
    assert (await client.get("/journal_entries", params={"limit": 3})).json() == [], "another business sees none"
    assert (await client.get("/journal_entries", params={"limit": 3, "after": ids[0]})).json() == [], "nor pages from our rows"


async def test_status_filter_keeps_only_those_statuses(client, as_principal):
    draft = await _entry(client, "2026-01-15")
    posted = await _entry(client, "2026-01-15")
    assert (await client.patch(f"/journal_entries/{posted['id']}/status", json={"status": "posted"})).status_code == 200
    only = (await client.get("/journal_entries", params={"status": "draft"})).json()
    assert [e["id"] for e in only] == [draft["id"]]
    both = (await client.get("/journal_entries", params=[("status", "draft"), ("status", "posted")])).json()
    assert {e["id"] for e in both} == {draft["id"], posted["id"]}
    as_principal(make_principal(role="admin"))
    assert (await client.get("/journal_entries", params={"status": "draft"})).json() == []
