import uuid


async def test_viewing_request_opens_a_deal_once(client, kernel_auth_header, principal):
    body = {
        "id": str(uuid.uuid4()),
        "org_id": principal.org_id,
        "payload": {"unit_title": "A2, Jacaranda Court", "name": "Baraka", "phone": "0700", "email": "b@example.com", "note": ""},
    }
    for _ in range(2):
        r = await client.post("/internal/webhooks/viewing-requested", headers=kernel_auth_header, json=body)
        assert r.status_code == 204, r.text
    deals = (await client.get("/opportunities")).json()
    assert len(deals) == 1
    assert deals[0]["contact_name"] == "Baraka" and deals[0]["stage"] == "new"
    assert "Viewing: A2, Jacaranda Court" in deals[0]["notes"]


async def test_hire_request_opens_a_deal_once(client, kernel_auth_header, principal):
    body = {
        "id": str(uuid.uuid4()),
        "org_id": principal.org_id,
        "payload": {"number": "H1A2B3C4D", "what": "Jet ski, 10:00 to 11:00", "name": "Amina", "phone": "0711", "note": ""},
    }
    for _ in range(2):
        r = await client.post("/internal/webhooks/hire-requested", headers=kernel_auth_header, json=body)
        assert r.status_code == 204, r.text
    deals = [d for d in (await client.get("/opportunities")).json() if d["contact_name"] == "Amina"]
    assert len(deals) == 1 and "Hire request H1A2B3C4D: Jet ski" in deals[0]["notes"]


async def test_stay_request_opens_a_deal_once(client, kernel_auth_header, principal):
    body = {
        "id": str(uuid.uuid4()),
        "org_id": principal.org_id,
        "payload": {"room_name": "101", "check_in": "2026-12-20", "check_out": "2026-12-22", "name": "Otieno",
                    "phone": "0722", "email": "", "note": ""},
    }
    for _ in range(2):
        r = await client.post("/internal/webhooks/stay-requested", headers=kernel_auth_header, json=body)
        assert r.status_code == 204, r.text
    deals = [d for d in (await client.get("/opportunities")).json() if d["contact_name"] == "Otieno"]
    assert len(deals) == 1 and "Stay: room 101, 2026-12-20 to 2026-12-22" in deals[0]["notes"]
