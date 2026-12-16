from friday_common.testing import make_principal


def _as_admin(as_principal, principal):
    admin = make_principal(org_id=principal.org_id, role="admin")
    as_principal(admin)
    return admin


async def _employee_with_wallet(client, as_principal, principal, admin, email="jane@example.com", wallet="0xabc"):
    as_principal(admin)
    employee = (await client.post("/employees", json={"name": "Jane", "email": email, "pay_rate_cents": 300000})).json()
    member = make_principal(org_id=principal.org_id, email=email)
    as_principal(member)
    await client.put("/me/wallet", json={"wallet_address": wallet, "wallet_network": "base"})
    as_principal(admin)
    return employee


async def test_member_cannot_create_payroll_run(client):
    resp = await client.post(
        "/payroll_runs",
        json={"period_start": "2026-01-01T00:00:00Z", "period_end": "2026-01-31T00:00:00Z", "employee_ids": []},
    )
    assert resp.status_code == 403


async def test_create_payroll_run_requires_at_least_one_employee(client, as_principal, principal):
    _as_admin(as_principal, principal)
    resp = await client.post(
        "/payroll_runs",
        json={"period_start": "2026-01-01T00:00:00Z", "period_end": "2026-01-31T00:00:00Z", "employee_ids": []},
    )
    assert resp.status_code == 422


async def test_create_payroll_run_with_wallet_connected_employee(client, as_principal, principal):
    admin = _as_admin(as_principal, principal)
    employee = await _employee_with_wallet(client, as_principal, principal, admin)

    resp = await client.post(
        "/payroll_runs",
        json={
            "period_start": "2026-01-01T00:00:00Z",
            "period_end": "2026-01-31T00:00:00Z",
            "employee_ids": [employee["id"]],
            "currency": "USD",
        },
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["status"] == "draft"
    assert body["total_amount_cents"] == 300000
    assert body["lines"][0]["status"] == "pending"
    assert body["lines"][0]["to_address"] == "0xabc"


async def test_employee_without_wallet_is_blocked_in_payroll_run(client, as_principal, principal):
    admin = _as_admin(as_principal, principal)
    employee = (await client.post("/employees", json={"name": "Bob", "email": "bob@example.com"})).json()

    resp = await client.post(
        "/payroll_runs",
        json={
            "period_start": "2026-01-01T00:00:00Z",
            "period_end": "2026-01-31T00:00:00Z",
            "employee_ids": [employee["id"]],
            "currency": "USD",
        },
    )
    assert resp.json()["lines"][0]["status"] == "blocked"


async def test_payroll_run_approve_then_pay_queues_payouts(client, as_principal, principal, monkeypatch):
    admin = _as_admin(as_principal, principal)
    employee = await _employee_with_wallet(client, as_principal, principal, admin)

    run = (
        await client.post(
            "/payroll_runs",
            json={
                "period_start": "2026-01-01T00:00:00Z",
                "period_end": "2026-01-31T00:00:00Z",
                "employee_ids": [employee["id"]],
                # A USD (crypto) run: no Kenyan deductions; a run's currency is now the business's by default.
                "currency": "USD",
            },
        )
    ).json()

    pay_before_approve = await client.post(f"/payroll_runs/{run['id']}/pay")
    assert pay_before_approve.status_code == 400

    approved = await client.post(f"/payroll_runs/{run['id']}/approve")
    assert approved.json()["status"] == "approved"

    captured = []

    async def fake_config(org_id, provider):
        return {"api_key": "test-key"}

    class FakeProvider:
        def __init__(self, config):
            pass

        async def request_payout(self, **kwargs):
            captured.append(kwargs)
            return {"id": "payout-1", "status": "pending"}

    monkeypatch.setattr("app.main.get_integration_config", fake_config)
    monkeypatch.setattr("app.main.AcynWalletProvider", FakeProvider)
    monkeypatch.setattr("app.main.FlowProvider", FakeProvider)

    paid = await client.post(f"/payroll_runs/{run['id']}/pay")
    assert paid.status_code == 200
    body = paid.json()
    assert body["status"] == "paying"
    assert body["lines"][0]["status"] == "sent"
    assert body["lines"][0]["external_id"] == "payout-1"
    assert len(captured) == 1
    assert captured[0]["amount"] == "3000.00"



async def test_refresh_status_confirms_and_marks_run_paid(client, as_principal, principal, monkeypatch):
    admin = _as_admin(as_principal, principal)
    employee = await _employee_with_wallet(client, as_principal, principal, admin)

    run = (
        await client.post(
            "/payroll_runs",
            json={
                "period_start": "2026-01-01T00:00:00Z",
                "period_end": "2026-01-31T00:00:00Z",
                "employee_ids": [employee["id"]],
                "currency": "USD",
            },
        )
    ).json()
    await client.post(f"/payroll_runs/{run['id']}/approve")

    async def fake_config(org_id, provider):
        return {"api_key": "test-key"}

    class FakeProviderSend:
        def __init__(self, config):
            pass

        async def request_payout(self, **kwargs):
            return {"id": "payout-1", "status": "pending"}

    monkeypatch.setattr("app.main.get_integration_config", fake_config)
    monkeypatch.setattr("app.main.AcynWalletProvider", FakeProviderSend)
    monkeypatch.setattr("app.main.FlowProvider", FakeProviderSend)
    await client.post(f"/payroll_runs/{run['id']}/pay")

    class FakeProviderStatus:
        def __init__(self, config):
            pass

        async def get_payout_status(self, payout_id):
            assert payout_id == "payout-1"
            return {"status": "completed"}

    monkeypatch.setattr("app.main.AcynWalletProvider", FakeProviderStatus)
    monkeypatch.setattr("app.main.FlowProvider", FakeProviderStatus)

    captured = {}

    async def fake_publish_event(event_type, org_id, payload, **_):
        captured["event_type"] = event_type
        captured["org_id"] = org_id
        captured["payload"] = payload

    monkeypatch.setattr("app.main.publish_event", fake_publish_event)

    resp = await client.post(f"/payroll_runs/{run['id']}/refresh-status")
    assert resp.status_code == 200
    body = resp.json()
    assert body["lines"][0]["status"] == "confirmed"
    assert body["status"] == "paid"

    assert captured["event_type"] == "minions.payroll_run.paid"
    assert captured["org_id"] == principal.org_id
    assert captured["payload"]["payroll_run_id"] == run["id"]
    assert captured["payload"]["amount_cents"] == 300000

    # A second refresh-status call on an already-paid run must not
    # republish -- Accounting's webhook is idempotent too, but there's no
    # reason to even call it again.
    captured.clear()
    resp = await client.post(f"/payroll_runs/{run['id']}/refresh-status")
    assert resp.status_code == 200
    assert captured == {}


async def test_refresh_status_does_not_publish_when_nothing_was_actually_paid(client, as_principal, principal, monkeypatch):
    """A run made up entirely of wallet-less (blocked) employees still
    reaches 'paid' once there's nothing left to poll for, but zero money
    moved -- there's nothing for Accounting to post."""
    admin = _as_admin(as_principal, principal)
    employee = (await client.post("/employees", json={"name": "Bob", "email": "bob@example.com"})).json()

    run = (
        await client.post(
            "/payroll_runs",
            json={
                "period_start": "2026-01-01T00:00:00Z",
                "period_end": "2026-01-31T00:00:00Z",
                "employee_ids": [employee["id"]],
                "currency": "USD",
            },
        )
    ).json()
    assert run["lines"][0]["status"] == "blocked"
    await client.post(f"/payroll_runs/{run['id']}/approve")

    async def fake_config(org_id, provider):
        return {"api_key": "test-key"}

    class FakeProvider:
        def __init__(self, config):
            pass

    monkeypatch.setattr("app.main.get_integration_config", fake_config)
    monkeypatch.setattr("app.main.AcynWalletProvider", FakeProvider)
    monkeypatch.setattr("app.main.FlowProvider", FakeProvider)
    await client.post(f"/payroll_runs/{run['id']}/pay")

    captured = {}

    async def fake_publish_event(event_type, org_id, payload, **_):
        captured["called"] = True

    monkeypatch.setattr("app.main.publish_event", fake_publish_event)

    resp = await client.post(f"/payroll_runs/{run['id']}/refresh-status")
    assert resp.status_code == 200
    assert resp.json()["status"] == "paid"
    assert captured == {}


async def test_my_payroll_shows_only_the_callers_own_lines(client, as_principal, principal):
    admin = _as_admin(as_principal, principal)
    jane = await _employee_with_wallet(client, as_principal, principal, admin, email="jane@example.com", wallet="0xjane")
    bob = await _employee_with_wallet(client, as_principal, principal, admin, email="bob@example.com", wallet="0xbob")

    await client.post(
        "/payroll_runs",
        json={
            "period_start": "2026-01-01T00:00:00Z",
            "period_end": "2026-01-31T00:00:00Z",
            "employee_ids": [jane["id"], bob["id"]],
        },
    )

    as_principal(make_principal(org_id=principal.org_id, email="jane@example.com"))
    resp = await client.get("/me/payroll")
    assert resp.status_code == 200
    body = resp.json()
    assert len(body) == 1
    assert body[0]["gross_amount_cents"] == 300000
    assert body[0]["run_status"] == "draft"
    assert body[0]["line_status"] == "pending"


async def test_my_payroll_is_empty_for_an_employee_with_no_runs(client, as_principal, principal):
    admin = _as_admin(as_principal, principal)
    await _employee_with_wallet(client, as_principal, principal, admin)

    as_principal(make_principal(org_id=principal.org_id, email="jane@example.com"))
    resp = await client.get("/me/payroll")
    assert resp.status_code == 200
    assert resp.json() == []


async def test_a_kes_run_works_out_the_payslip_and_pays_the_net(client, as_principal, principal, monkeypatch):
    """Kenyan deductions on a KES run (HR plan phase 2): the line keeps NSSF,
    SHIF, Housing Levy and PAYE; the payout is the net; staff see their payslip."""
    admin = _as_admin(as_principal, principal)
    employee = (await client.post("/employees", json={"name": "Jane", "email": "jane@example.com", "pay_rate_cents": 10_000_000})).json()
    as_principal(make_principal(org_id=principal.org_id, email="jane@example.com"))
    await client.put("/me/wallet", json={"wallet_address": "0xabc", "wallet_network": "base"})
    as_principal(admin)
    run = (
        await client.post(
            "/payroll_runs",
            json={"period_start": "2026-03-01T00:00:00Z", "period_end": "2026-03-31T00:00:00Z", "currency": "KES", "employee_ids": [employee["id"]]},
        )
    ).json()
    line = run["lines"][0]
    assert (line["nssf_cents"], line["shif_cents"], line["levy_cents"], line["paye_cents"]) == (600_000, 275_000, 150_000, 1_930_835)
    assert line["net_cents"] == 7_044_165 and line["employer_nssf_cents"] == 600_000

    captured = []

    async def fake_config(org_id, provider):
        return {"api_key": "test-key"}

    class FakeProvider:
        def __init__(self, config):
            pass

        async def request_payout(self, **kwargs):
            captured.append(kwargs)
            return {"id": "payout-1", "status": "pending"}

    monkeypatch.setattr("app.main.get_integration_config", fake_config)
    monkeypatch.setattr("app.main.AcynWalletProvider", FakeProvider)
    monkeypatch.setattr("app.main.FlowProvider", FakeProvider)
    await client.post(f"/payroll_runs/{run['id']}/approve")
    await client.post(f"/payroll_runs/{run['id']}/pay")
    assert captured[0]["amount"] == "70441.65"  # the net, not the gross

    as_principal(make_principal(org_id=principal.org_id, email="jane@example.com"))
    [mine] = (await client.get("/me/payroll")).json()
    assert mine["gross_amount_cents"] == 10_000_000 and mine["paye_cents"] == 1_930_835 and mine["net_cents"] == 7_044_165


async def test_a_run_with_nobody_named_takes_everyone_active_with_pay(client, as_principal, principal):
    """People > Payroll > New sends no list: the run takes every active person
    whose pay is set up, in the business's currency."""
    admin = _as_admin(as_principal, principal)
    paid = await _employee_with_wallet(client, as_principal, principal, admin)
    await client.post("/employees", json={"name": "No pay yet", "email": "nopay@example.com", "pay_rate_cents": 0})
    gone = (await client.post("/employees", json={"name": "Left", "email": "left@example.com", "pay_rate_cents": 200000})).json()
    left = await client.patch(f"/employees/{gone['id']}", json={"name": "Left", "email": "left@example.com", "pay_rate_cents": 200000, "status": "inactive"})
    assert left.status_code == 200, left.text
    resp = await client.post("/payroll_runs", json={"period_start": "2026-02-01T00:00:00Z", "period_end": "2026-02-28T00:00:00Z"})
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert [ln["employee_id"] for ln in body["lines"]] == [paid["id"]]
    assert body["currency"] == "KES"  # the kernel isn't there in tests: the fallback
    bad = await client.post("/payroll_runs", json={"period_start": "2026-03-31T00:00:00Z", "period_end": "2026-03-01T00:00:00Z"})
    assert bad.status_code == 422
