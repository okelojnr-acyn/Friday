import json
import uuid
from dataclasses import replace

from sqlalchemy import text

from friday_common.db import make_engine
from friday_common.settings import get_settings
from friday_common.testing import make_principal


async def _unit(client, **extra):
    b = (await client.post("/properties", json={"name": "Jacaranda Court", "area": "Kilimani"})).json()
    r = await client.post(
        "/units", json={"property_id": b["id"], "label": "A2", "bedrooms": 2, "bathrooms": 1, "rent_cents": 4_500_000,
                        "deposit_cents": 4_500_000, **extra}
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _outbox(event_type: str) -> list[dict]:
    async with make_engine().connect() as conn:
        rows = await conn.execute(
            text(f'SELECT payload FROM "{get_settings().db_schema}".event_outbox WHERE type = :t ORDER BY created_at'), {"t": event_type}
        )
        return [p if isinstance(p, dict) else json.loads(p) for (p,) in rows]


LET = {"tenant_name": "Wanjiru", "tenant_phone": "0712 345 678", "tenant_email": "W@example.com", "start_on": "2026-12-01",
       "due_day": 5}


async def test_let_a_unit_once_even_when_retried(client):
    unit = await _unit(client)
    first = await client.post(f"/units/{unit['id']}/let", json=LET)
    assert first.status_code == 201, first.text
    again = await client.post(f"/units/{unit['id']}/let", json=LET)
    assert again.status_code == 200
    assert again.json()["id"] == first.json()["id"]

    lease = first.json()
    assert lease["rent_cents"] == 4_500_000 and lease["deposit_cents"] == 4_500_000  # the unit's, by default
    units = (await client.get("/units")).json()
    assert units[0]["status"] == "let" and units[0]["lease"]["tenant_name"] == "Wanjiru"
    # One event for Invoicing (tenant, deposit, monthly rent), however often it's tapped.
    started = [e for e in await _outbox("properties.lease.started") if e["lease_id"] == lease["id"]]
    assert len(started) == 1
    assert started[0]["unit_title"] == "A2, Jacaranda Court" and started[0]["tenant_email"] == "w@example.com"


async def test_end_a_lease_now_frees_the_unit_and_stops_the_rent(client):
    unit = await _unit(client)
    lease = (await client.post(f"/units/{unit['id']}/let", json=LET)).json()
    r = await client.post(f"/leases/{lease['id']}/end", json={})
    assert r.status_code == 200, r.text
    assert r.json()["ended_at"] is not None
    assert (await client.get("/units")).json()[0]["status"] == "vacant"
    assert any(e["lease_id"] == lease["id"] for e in await _outbox("properties.lease.ended"))
    assert (await client.post(f"/leases/{lease['id']}/end", json={})).status_code == 409
    # Free again: it can be let to someone new, and its history keeps both.
    assert (await client.post(f"/units/{unit['id']}/let", json={**LET, "tenant_name": "Otieno"})).status_code == 201
    assert len((await client.get("/leases", params={"unit_id": unit["id"]})).json()) == 2


async def test_notice_then_the_day_comes(client, kernel_auth_header, principal):
    unit = await _unit(client)
    lease = (await client.post(f"/units/{unit['id']}/let", json=LET)).json()
    r = await client.post(f"/leases/{lease['id']}/end", json={"end_on": "2099-01-31"})
    assert r.status_code == 200 and r.json()["ended_at"] is None
    assert (await client.get("/units")).json()[0]["status"] == "notice"
    # The scheduled event arrives on the day.
    hook = await client.post(
        "/internal/webhooks/lease-ended", headers=kernel_auth_header,
        json={"id": str(uuid.uuid4()), "org_id": principal.org_id, "payload": {"lease_id": lease["id"]}},
    )
    assert hook.status_code == 204
    assert (await client.get("/units")).json()[0]["status"] == "vacant"


async def test_viewing_request_is_a_crm_deal_too(client):
    unit = await _unit(client)
    r = await client.post("/requests", json={"kind": "viewing", "unit_id": unit["id"], "name": "Baraka", "phone": "0700"})
    assert r.status_code == 201 and r.json()["status"] == "new"
    assert any(e["request_id"] == r.json()["id"] for e in await _outbox("properties.viewing.requested"))
    moved = await client.patch(f"/requests/{r.json()['id']}", json={"status": "booked"})
    assert moved.json()["status"] == "booked"
    assert (await client.patch(f"/requests/{r.json()['id']}", json={"status": "bogus"})).status_code == 422


async def test_public_listings_are_vacant_listed_units_of_that_business(client, as_principal, principal):
    shown = await _unit(client, listed=True, tags=["parking", " "])
    await _unit(client)  # not listed
    let = await _unit(client, listed=True)
    await client.post(f"/units/{let['id']}/let", json=LET)
    r = await client.put(f"/units/{shown['id']}/photos", params={"panorama": "true"}, content=b"RIFFxxxxWEBP",
                         headers={"Content-Type": "image/webp"})
    assert r.status_code == 201 and r.json()["is_360"] is True

    other = make_principal(role="admin")
    as_principal(other)
    await _unit(client, listed=True)  # another business's

    as_principal(replace(principal, role="shop", via="shop"))
    listings = (await client.get("/shop/listings")).json()
    assert [x["id"] for x in listings] == [shown["id"]]
    assert listings[0]["tags"] == ["parking"] and listings[0]["area"] == "Kilimani"
    assert listings[0]["photos"] == [{"n": 1, "is_360": True, "sha": r.json()["sha"]}]
    photo = await client.get(f"/shop/listings/{shown['id']}/photos/1")
    assert photo.status_code == 200 and photo.headers["content-type"] == "image/webp"
    assert (await client.get(f"/shop/listings/{let['id']}/photos/1")).status_code == 404

    v = await client.post("/shop/viewings", json={"unit_id": shown["id"], "name": "Site visitor", "email": "v@example.com"})
    assert v.status_code == 201
    assert (await client.post("/shop/viewings", json={"unit_id": let["id"], "name": "X", "phone": "1"})).status_code == 404

    # A staff token isn't the website's, and the website's isn't staff's.
    as_principal(principal)
    assert (await client.get("/shop/listings")).status_code == 403
    assert len((await client.get("/requests")).json()) == 1


async def test_rls_keeps_businesses_apart(client, as_principal):
    unit = await _unit(client)
    as_principal(make_principal(role="admin"))
    assert (await client.get("/units")).json() == []
    assert (await client.get("/properties")).json() == []
    assert (await client.post(f"/units/{unit['id']}/let", json=LET)).status_code == 404
    # Row-level security itself, not only the WHERE: a raw read under another org sees nothing.
    async with make_engine().begin() as conn:
        await conn.execute(text("SELECT set_config('app.current_org_id', :o, true)"), {"o": str(uuid.uuid4())})
        if (await conn.execute(text("SELECT current_setting('is_superuser')"))).scalar() == "off":  # CI's friday_app
            units = f'"{get_settings().db_schema}".units'
            assert (await conn.execute(text(f"SELECT count(*) FROM {units}"))).scalar() == 0


async def test_who_may(client, as_principal, principal):
    unit = await _unit(client)
    as_principal(replace(principal, role="member", perms=("cashier",)))
    assert (await client.get("/units")).status_code == 403
    as_principal(replace(principal, role="member", perms=("sales",)))
    assert (await client.get("/units")).status_code == 200
    assert (await client.post(f"/units/{unit['id']}/let", json=LET)).status_code == 201


async def test_requests_filter_by_status_for_the_rail_badge(client, as_principal):
    unit = await _unit(client)
    new = (await client.post("/requests", json={"kind": "viewing", "unit_id": unit["id"], "name": "A", "phone": "0700"})).json()
    booked = (await client.post("/requests", json={"kind": "viewing", "unit_id": unit["id"], "name": "B", "phone": "0701"})).json()
    await client.patch(f"/requests/{booked['id']}", json={"status": "booked"})
    assert [r["id"] for r in (await client.get("/requests", params={"status": "new"})).json()] == [new["id"]]
    assert len((await client.get("/requests")).json()) == 2
    as_principal(make_principal(role="admin"))
    assert (await client.get("/requests", params={"status": "new"})).json() == []


async def test_a_360_tour_link_is_https_only_and_reaches_the_website(client, principal, as_principal):
    for bad in ("http://kuula.co/share/abc", "javascript:alert(1)", 'https://x.co/"onmouseover=1'):
        r = await client.post("/properties", json={"name": "Tour Court"})
        assert (await client.post("/units", json={"property_id": r.json()["id"], "label": "T1", "tour_url": bad})).status_code == 422
    unit = await _unit(client, listed=True, tour_url="https://kuula.co/share/collection/7Y3cX")
    assert unit["tour_url"] == "https://kuula.co/share/collection/7Y3cX"
    cleared = await client.patch(f"/units/{unit['id']}", json={"tour_url": ""})
    assert cleared.json()["tour_url"] == ""
    await client.patch(f"/units/{unit['id']}", json={"tour_url": "https://my.matterport.com/show/?m=abc"})
    as_principal(replace(principal, role="shop", via="shop"))
    shown = [x for x in (await client.get("/shop/listings")).json() if x["id"] == unit["id"]]
    assert shown[0]["tour_url"] == "https://my.matterport.com/show/?m=abc"


async def test_mistakes_can_be_removed_but_history_stays(client):
    b = (await client.post("/properties", json={"name": "Typo Cout"})).json()
    assert (await client.patch(f"/properties/{b['id']}", json={"name": "Typo Court", "area": "Lavington"})).json()["name"] == "Typo Court"
    spare = (await client.post("/units", json={"property_id": b["id"], "label": "X1"})).json()
    let = (await client.post("/units", json={"property_id": b["id"], "label": "X2", "rent_cents": 100_000})).json()
    lease = (await client.post(f"/units/{let['id']}/let", json=LET)).json()
    await client.post(f"/leases/{lease['id']}/end", json={})
    assert (await client.delete(f"/properties/{b['id']}")).status_code == 409  # units first
    assert (await client.delete(f"/units/{let['id']}")).status_code == 409  # it was let: history stays
    assert (await client.delete(f"/units/{spare['id']}")).status_code == 204
    assert [u["label"] for u in (await client.get("/units")).json() if u["property_id"] == b["id"]] == ["X2"]
