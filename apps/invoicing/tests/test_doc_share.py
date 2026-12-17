"""The customer link to an invoice (app/doc_share.py)."""

from app import doc_share
from app import main as main_mod


async def test_shared_invoice_opens_without_sign_in_and_can_be_withdrawn(client, principal, monkeypatch):
    async def no_pay_request(*_a, **_k):
        return ""

    async def brand(org_id):
        return {
            "name": "Duka",
            "store_name": "Duka Fresh",
            "primary_color": "#0a7d3b",
            "tax_pin": "P051234567Q",
            "logo_sha": "abc",
            "secret": "x",
        }

    monkeypatch.setattr(main_mod.pay_requests, "start", no_pay_request)
    monkeypatch.setattr(doc_share, "brand", brand)
    c = (await client.post("/customers", json={"name": "Otieno", "company": "Otieno Traders"})).json()
    inv = (
        await client.post(
            "/invoices",
            json={
                "customer_id": c["id"],
                "currency": "KES",
                "lines": [
                    {"description": "Work", "quantity": 2, "unit_price_cents": 50_000, "tax_rate_bp": 1600}
                ],
            },
        )
    ).json()
    assert (await client.post(f"/invoices/{inv['id']}/share")).status_code == 400, "a draft isn't shared"
    await client.patch(f"/invoices/{inv['id']}/status", json={"status": "sent"})

    first = (await client.post(f"/invoices/{inv['id']}/share")).json()
    again = (await client.post(f"/invoices/{inv['id']}/share")).json()
    assert first == again and first["org"] == principal.org_id and len(first["token"]) >= 30, (
        "one link per invoice"
    )

    url = f"/external/webhooks/invoice-doc?o={first['org']}&t={first['token']}"
    r = await client.get(url, headers={"Authorization": ""})
    body = r.json()
    assert r.status_code == 200
    assert body["invoice"]["number"] == inv["number"] and body["invoice"]["total_cents"] == 116_000
    line = body["invoice"]["lines"][0]
    assert (
        line["description"] == "Work"
        and line["tax_cents"] == 16_000
        and set(line) <= set(doc_share.LINE_FIELDS)
    )
    assert (
        "id" not in body["invoice"]
        and "customer_id" not in body["invoice"]
        and "payments" not in body["invoice"]
    ), "only what the paper shows"
    assert body["buyer"] == {"name": "Otieno Traders"}
    assert (
        body["seller"]["store_name"] == "Duka Fresh"
        and body["seller"]["logo_sha"] == "abc"
        and "secret" not in body["seller"]
    )

    wrong = first["token"][:-1] + ("A" if first["token"][-1] != "A" else "B")
    assert (await client.get(f"/external/webhooks/invoice-doc?o={first['org']}&t={wrong}")).status_code == 404
    assert (
        await client.get(f"/external/webhooks/invoice-doc?o=not-a-uuid&t={first['token']}")
    ).status_code == 404
    other = "00000000-0000-4000-8000-000000000001"
    assert (
        await client.get(f"/external/webhooks/invoice-doc?o={other}&t={first['token']}")
    ).status_code == 404, "another business's id never opens it"

    assert (await client.delete(f"/invoices/{inv['id']}/share")).status_code == 204
    assert (await client.get(url)).status_code == 404, "a withdrawn link stops opening"
    fresh = (await client.post(f"/invoices/{inv['id']}/share")).json()
    assert fresh["token"] != first["token"]
