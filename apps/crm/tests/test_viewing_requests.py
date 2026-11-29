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
