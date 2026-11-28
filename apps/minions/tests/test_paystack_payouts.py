"""Fiat payouts through the business's own Paystack (Transfers): payroll
lines and pay-back claims. Never calls Paystack: a fake answers recipient,
transfer and verify, and refuses a repeated reference as Paystack does."""

import uuid

import pytest
from friday_common.testing import make_principal

PERIOD = {"period_start": "2026-01-01T00:00:00Z", "period_end": "2026-01-31T00:00:00Z"}


@pytest.fixture
def paystack(monkeypatch):
    """`transfers`: reference -> Paystack's status; `answer`: the status a
    new transfer gets; `fail_with`: an error a new transfer raises."""
    state = {"recipients": [], "transfers": {}, "answer": "pending", "fail_with": None, "reasons": {}}

    class FakePaystack:
        def __init__(self, config):
            assert config["secret_key"] == "sk_test_x"

        async def create_transfer_recipient(self, **kw):
            state["recipients"].append(kw)
            return f"RCP_{len(state['recipients'])}"

        async def transfer(self, amount_cents, currency, recipient, reference, reason):
            if state["fail_with"]:
                raise RuntimeError(state["fail_with"])
            if reference in state["transfers"]:
                raise RuntimeError("Duplicate Transfer Reference")
            state["transfers"][reference] = state["answer"]
            return {"status": state["answer"], "transfer_code": "TRF_1"}

        async def verify_transfer(self, reference):
            return {"status": state["transfers"].get(reference, ""), "reason": state["reasons"].get(reference, "")}

    async def config(org_id, provider):
        return {"secret_key": "sk_test_x"} if provider == "paystack" else {}

    events = []

    async def publish(event_type, org_id, payload, **_):
        events.append((event_type, payload))

    monkeypatch.setattr("app.main.get_integration_config", config)
    monkeypatch.setattr("app.main.PaystackProvider", FakePaystack)
    monkeypatch.setattr("app.main.publish_event", publish)
    state["events"] = events
    return state


def _admin(as_principal, principal):
    admin = make_principal(org_id=principal.org_id, role="admin")
    as_principal(admin)
    return admin


async def _person(client, email="jane@example.com", number="+254 712 345 678"):
    r = await client.post(
        "/employees",
        json={"name": "Jane", "email": email, "pay_rate_cents": 300000, "payout_kind": "mpesa", "payout_number": number},
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _fiat_run(client, *employee_ids):
    run = (await client.post("/payroll_runs", json={**PERIOD, "payout_method": "fiat", "currency": "KES", "employee_ids": list(employee_ids)})).json()
    assert (await client.post(f"/payroll_runs/{run['id']}/approve")).status_code == 200
    return run


async def _webhook(client, kernel_auth_header, org_id, reference):
    body = {"id": uuid.uuid4().hex, "org_id": org_id, "payload": {"reference": reference, "event": "transfer.success"}}
    r = await client.post("/internal/webhooks/paystack-transfer", json=body, headers=kernel_auth_header)
    assert r.status_code == 204, r.text


async def test_fiat_payroll_pays_by_paystack_and_the_webhook_settles_it(client, as_principal, principal, paystack, kernel_auth_header):
    _admin(as_principal, principal)
    jane = await _person(client)
    run = await _fiat_run(client, jane["id"])

    body = (await client.post(f"/payroll_runs/{run['id']}/pay")).json()
    line = body["lines"][0]
    assert body["status"] == "paying" and line["status"] == "sent"
    ref = line["external_id"]
    assert ref.startswith(principal.org_id.replace("-", "") + "-") and 16 <= len(ref) <= 50
    assert paystack["recipients"] == [
        {"type": "mobile_money", "name": "Jane", "account_number": "0712345678", "bank_code": "MPESA", "currency": "KES"}
    ]

    # Paying again sends nothing more: the line is already with Paystack.
    await client.post(f"/payroll_runs/{run['id']}/pay")
    assert list(paystack["transfers"]) == [ref]

    paystack["transfers"][ref] = "success"
    await _webhook(client, kernel_auth_header, principal.org_id, ref)
    run_now = next(r for r in (await client.get("/payroll_runs")).json() if r["id"] == run["id"])
    assert run_now["status"] == "paid" and run_now["lines"][0]["status"] == "confirmed"
    paid = [p for t, p in paystack["events"] if t == "minions.payroll_run.paid"]
    assert len(paid) == 1 and paid[0]["method"] == "paystack" and paid[0]["amount_cents"] == line["net_cents"]

    # A repeat of the event changes nothing and books nothing twice.
    await _webhook(client, kernel_auth_header, principal.org_id, ref)
    assert len([t for t, _ in paystack["events"] if t == "minions.payroll_run.paid"]) == 1


async def test_the_recipient_is_made_once_and_reused(client, as_principal, principal, paystack):
    _admin(as_principal, principal)
    jane = await _person(client)
    for _ in range(2):
        run = await _fiat_run(client, jane["id"])
        await client.post(f"/payroll_runs/{run['id']}/pay")
    assert len(paystack["recipients"]) == 1 and len(paystack["transfers"]) == 2

    # New pay details: a new recipient.
    await client.patch(f"/employees/{jane['id']}", json={**jane, "payout_number": "0799000111"})
    run = await _fiat_run(client, jane["id"])
    await client.post(f"/payroll_runs/{run['id']}/pay")
    assert [r["account_number"] for r in paystack["recipients"]] == ["0712345678", "0799000111"]


async def test_a_retry_after_a_crash_never_pays_twice(client, as_principal, principal, paystack):
    """Paystack has the transfer but Friday never saved it (a crash): the
    retry uses the same reference, Paystack refuses it, and the line takes
    the transfer Paystack already has."""
    _admin(as_principal, principal)
    jane = await _person(client)
    run = await _fiat_run(client, jane["id"])
    line_id = run["lines"][0]["id"]
    from app.main import _transfer_reference

    ref = _transfer_reference(principal.org_id, "line", line_id, 0)
    assert ref == _transfer_reference(principal.org_id, "line", line_id, 0)
    paystack["transfers"][ref] = "pending"  # sent before the crash

    body = (await client.post(f"/payroll_runs/{run['id']}/pay")).json()
    assert body["lines"][0]["status"] == "sent" and body["lines"][0]["external_id"] == ref
    assert list(paystack["transfers"]) == [ref]


async def test_a_failed_transfer_leaves_the_line_unpaid_with_why(client, as_principal, principal, paystack, kernel_auth_header):
    _admin(as_principal, principal)
    jane = await _person(client)
    run = await _fiat_run(client, jane["id"])
    ref = (await client.post(f"/payroll_runs/{run['id']}/pay")).json()["lines"][0]["external_id"]

    paystack["transfers"][ref], paystack["reasons"][ref] = "failed", "Account number is invalid"
    await _webhook(client, kernel_auth_header, principal.org_id, ref)
    line = next(r for r in (await client.get("/payroll_runs")).json() if r["id"] == run["id"])["lines"][0]
    assert line["status"] == "pending" and "Account number is invalid" in line["payout_error"]

    # Paid again: a new reference, so Paystack takes it.
    again = (await client.post(f"/payroll_runs/{run['id']}/pay")).json()["lines"][0]
    assert again["status"] == "sent" and again["external_id"] != ref and again["payout_error"] == ""


async def test_low_balance_and_missing_details_say_so(client, as_principal, principal, paystack):
    _admin(as_principal, principal)
    nopay = (await client.post("/employees", json={"name": "Bob", "email": "bob@example.com", "pay_rate_cents": 100000})).json()
    run = await _fiat_run(client, nopay["id"])
    line = (await client.post(f"/payroll_runs/{run['id']}/pay")).json()["lines"][0]
    assert line["status"] == "pending" and "Pay details" in line["payout_error"]

    jane = await _person(client)
    run = await _fiat_run(client, jane["id"])
    paystack["fail_with"] = "Your balance is not enough to fulfil this request"
    line = (await client.post(f"/payroll_runs/{run['id']}/pay")).json()["lines"][0]
    assert line["status"] == "pending" and "balance is too low" in line["payout_error"]


async def test_a_pay_back_claim_through_paystack(client, as_principal, principal, paystack, kernel_auth_header):
    admin = _admin(as_principal, principal)
    await _person(client, email=principal.email)
    as_principal(principal)
    claim = (await client.post("/expense_claims", json={"description": "Taxi", "amount_cents": 2500, "currency": "KES"})).json()
    as_principal(admin)
    await client.patch(f"/expense_claims/{claim['id']}/status", json={"status": "approved"})

    # Only who handles pay may send it.
    as_principal(principal)
    assert (await client.post(f"/expense_claims/{claim['id']}/pay", json={"method": "paystack"})).status_code == 403
    as_principal(admin)

    paystack["answer"] = "otp"
    r = (await client.post(f"/expense_claims/{claim['id']}/pay", json={"method": "paystack"})).json()
    assert r["status"] == "processing" and "OTP" in r["payout_error"]
    ref = r["paid_reference"]

    paystack["transfers"][ref] = "success"
    await _webhook(client, kernel_auth_header, principal.org_id, ref)
    paid = next(c for c in (await client.get("/expense_claims")).json() if c["id"] == claim["id"])
    assert paid["status"] == "paid" and paid["paid_method"] == "paystack" and paid["payout_error"] == ""
    booked = [p for t, p in paystack["events"] if t == "minions.expense_claim.paid"]
    assert len(booked) == 1 and booked[0]["method"] == "paystack" and booked[0]["amount_cents"] == 2500


async def test_a_claim_paystack_refuses_stays_approved(client, as_principal, principal, paystack):
    admin = _admin(as_principal, principal)
    await _person(client, email=principal.email)
    as_principal(principal)
    claim = (await client.post("/expense_claims", json={"description": "Taxi", "amount_cents": 2500, "currency": "KES"})).json()
    as_principal(admin)
    await client.patch(f"/expense_claims/{claim['id']}/status", json={"status": "approved"})

    paystack["fail_with"] = "Insufficient balance"
    r = await client.post(f"/expense_claims/{claim['id']}/pay", json={"method": "paystack"})
    assert r.status_code == 400 and "balance is too low" in r.json()["detail"]
    still = next(c for c in (await client.get("/expense_claims")).json() if c["id"] == claim["id"])
    assert still["status"] == "approved"


async def test_member_cannot_pay_a_payroll_run(client, as_principal, principal, paystack):
    _admin(as_principal, principal)
    jane = await _person(client)
    run = await _fiat_run(client, jane["id"])
    as_principal(make_principal(org_id=principal.org_id, role="member"))
    assert (await client.post(f"/payroll_runs/{run['id']}/pay")).status_code == 403
    assert paystack["transfers"] == {}
