import uuid


async def _journal_entries(client):
    return (await client.get("/journal_entries")).json()


async def _account_id(client, code: str) -> str:
    accounts = (await client.get("/accounts")).json()
    return next(a["id"] for a in accounts if a["code"] == code)


async def test_invoice_paid_posts_cash_revenue_and_tax(client, kernel_auth_header, principal):
    invoice_id = str(uuid.uuid4())
    resp = await client.post(
        "/internal/webhooks/invoice-paid",
        headers=kernel_auth_header,
        json={
            "org_id": principal.org_id,
            "payload": {
                "invoice_id": invoice_id,
                "invoice_number": "INV-0001",
                "subtotal_cents": 10000,
                "tax_cents": 800,
                "paid_amount_cents": 10800,
                "lines": [],
            },
        },
    )
    assert resp.status_code == 204

    entries = await _journal_entries(client)
    assert len(entries) == 1
    entry = entries[0]
    assert entry["source"] == "invoicing"
    assert entry["source_ref"] == invoice_id
    assert entry["status"] == "posted"
    assert entry["total_debit_cents"] == 10800
    assert entry["total_credit_cents"] == 10800

    cash = await _account_id(client, "1010")
    revenue = await _account_id(client, "4000")
    tax_payable = await _account_id(client, "2200")
    by_account = {line["account_id"]: line for line in entry["lines"]}
    assert by_account[cash]["debit_cents"] == 10800
    assert by_account[revenue]["credit_cents"] == 10000
    assert by_account[tax_payable]["credit_cents"] == 800


async def test_invoice_paid_mirrors_sides_for_a_refund(client, kernel_auth_header, principal):
    """A POS return or credit note publishes a negative amount -- the
    ledger itself must never carry a negative entry."""
    invoice_id = str(uuid.uuid4())
    resp = await client.post(
        "/internal/webhooks/invoice-paid",
        headers=kernel_auth_header,
        json={
            "org_id": principal.org_id,
            "payload": {
                "invoice_id": invoice_id,
                "invoice_number": "RET-0001",
                "subtotal_cents": -5000,
                "tax_cents": -400,
                "paid_amount_cents": -5400,
                "lines": [],
            },
        },
    )
    assert resp.status_code == 204

    entries = await _journal_entries(client)
    entry = entries[0]
    assert entry["total_debit_cents"] == 5400
    assert entry["total_credit_cents"] == 5400

    cash = await _account_id(client, "1010")
    revenue = await _account_id(client, "4000")
    tax_payable = await _account_id(client, "2200")
    by_account = {line["account_id"]: line for line in entry["lines"]}
    assert by_account[cash]["credit_cents"] == 5400
    assert by_account[revenue]["debit_cents"] == 5000
    assert by_account[tax_payable]["debit_cents"] == 400


async def test_invoice_paid_is_idempotent_on_replay(client, kernel_auth_header, principal):
    invoice_id = str(uuid.uuid4())
    body = {
        "org_id": principal.org_id,
        "payload": {
            "invoice_id": invoice_id,
            "invoice_number": "INV-0002",
            "subtotal_cents": 2000,
            "tax_cents": 0,
            "paid_amount_cents": 2000,
            "lines": [],
        },
    }
    for _ in range(2):
        resp = await client.post("/internal/webhooks/invoice-paid", headers=kernel_auth_header, json=body)
        assert resp.status_code == 204

    assert len(await _journal_entries(client)) == 1


async def test_invoice_paid_requires_kernel_token(client, principal):
    resp = await client.post(
        "/internal/webhooks/invoice-paid",
        json={"org_id": principal.org_id, "payload": {"invoice_id": str(uuid.uuid4())}},
    )
    assert resp.status_code == 401


async def test_pos_sale_cogs_posts_for_lines_with_a_known_cost(client, kernel_auth_header, principal):
    resp = await client.post(
        "/internal/webhooks/pos-sale-cogs",
        headers=kernel_auth_header,
        json={
            "org_id": principal.org_id,
            "payload": {
                "invoice_number": "POS-0001",
                "lines": [
                    {"product_id": str(uuid.uuid4()), "quantity": 3, "unit_cost_cents": 200},
                    {"product_id": str(uuid.uuid4()), "quantity": 1, "unit_cost_cents": None},
                ],
            },
        },
    )
    assert resp.status_code == 204

    entries = await _journal_entries(client)
    assert len(entries) == 1
    entry = entries[0]
    assert entry["source"] == "pos"
    assert entry["source_ref"] == "POS-0001"
    assert entry["total_debit_cents"] == 600
    assert entry["total_credit_cents"] == 600

    cogs = await _account_id(client, "5000")
    inventory_asset = await _account_id(client, "1400")
    by_account = {line["account_id"]: line for line in entry["lines"]}
    assert by_account[cogs]["debit_cents"] == 600
    assert by_account[inventory_asset]["credit_cents"] == 600


async def test_pos_sale_cogs_skips_lines_with_no_cost(client, kernel_auth_header, principal):
    """Freeform/ad-hoc POS lines (or any line rung up before POS threaded
    cost through) carry no unit_cost_cents -- a documented gap, not a bug:
    there's no cost to post against, so no entry is created at all."""
    resp = await client.post(
        "/internal/webhooks/pos-sale-cogs",
        headers=kernel_auth_header,
        json={
            "org_id": principal.org_id,
            "payload": {"invoice_number": "POS-0002", "lines": [{"quantity": 1, "unit_cost_cents": None}]},
        },
    )
    assert resp.status_code == 204
    assert await _journal_entries(client) == []


async def test_pos_sale_cogs_reverses_for_a_return(client, kernel_auth_header, principal):
    """return_pos_sale republishes the same event shape with negated
    quantities -- the COGS entry should reverse (Cr COGS / Dr Inventory)
    rather than post a negative amount."""
    resp = await client.post(
        "/internal/webhooks/pos-sale-cogs",
        headers=kernel_auth_header,
        json={
            "org_id": principal.org_id,
            "payload": {
                "invoice_number": "RET-0002",
                "lines": [{"product_id": str(uuid.uuid4()), "quantity": -2, "unit_cost_cents": 150}],
            },
        },
    )
    assert resp.status_code == 204

    entries = await _journal_entries(client)
    entry = entries[0]
    assert entry["total_debit_cents"] == 300
    assert entry["total_credit_cents"] == 300

    cogs = await _account_id(client, "5000")
    inventory_asset = await _account_id(client, "1400")
    by_account = {line["account_id"]: line for line in entry["lines"]}
    assert by_account[cogs]["credit_cents"] == 300
    assert by_account[inventory_asset]["debit_cents"] == 300


async def test_pos_sale_cogs_is_idempotent_on_replay(client, kernel_auth_header, principal):
    body = {
        "org_id": principal.org_id,
        "payload": {
            "invoice_number": "POS-0003",
            "lines": [{"product_id": str(uuid.uuid4()), "quantity": 1, "unit_cost_cents": 500}],
        },
    }
    for _ in range(2):
        resp = await client.post("/internal/webhooks/pos-sale-cogs", headers=kernel_auth_header, json=body)
        assert resp.status_code == 204

    assert len(await _journal_entries(client)) == 1


async def test_pos_sale_cogs_requires_kernel_token(client, principal):
    resp = await client.post(
        "/internal/webhooks/pos-sale-cogs",
        json={"org_id": principal.org_id, "payload": {"lines": []}},
    )
    assert resp.status_code == 401


async def test_payroll_paid_posts_salary_expense_and_cash(client, kernel_auth_header, principal):
    payroll_run_id = str(uuid.uuid4())
    resp = await client.post(
        "/internal/webhooks/payroll-paid",
        headers=kernel_auth_header,
        json={
            "org_id": principal.org_id,
            "payload": {"payroll_run_id": payroll_run_id, "amount_cents": 250000, "currency": "USD"},
        },
    )
    assert resp.status_code == 204

    entries = await _journal_entries(client)
    assert len(entries) == 1
    entry = entries[0]
    assert entry["source"] == "payroll"
    assert entry["source_ref"] == payroll_run_id
    assert entry["status"] == "posted"
    assert entry["total_debit_cents"] == 250000
    assert entry["total_credit_cents"] == 250000

    salary_expense = await _account_id(client, "6000")
    cash = await _account_id(client, "1010")
    by_account = {line["account_id"]: line for line in entry["lines"]}
    assert by_account[salary_expense]["debit_cents"] == 250000
    assert by_account[cash]["credit_cents"] == 250000


async def test_payroll_paid_is_idempotent_on_replay(client, kernel_auth_header, principal):
    body = {
        "org_id": principal.org_id,
        "payload": {"payroll_run_id": str(uuid.uuid4()), "amount_cents": 1000, "currency": "USD"},
    }
    for _ in range(2):
        resp = await client.post("/internal/webhooks/payroll-paid", headers=kernel_auth_header, json=body)
        assert resp.status_code == 204

    assert len(await _journal_entries(client)) == 1


async def test_payroll_paid_skips_zero_amount(client, kernel_auth_header, principal):
    """Every line in the run blocked/failed -- nothing was actually paid,
    so there's nothing to post."""
    resp = await client.post(
        "/internal/webhooks/payroll-paid",
        headers=kernel_auth_header,
        json={"org_id": principal.org_id, "payload": {"payroll_run_id": str(uuid.uuid4()), "amount_cents": 0}},
    )
    assert resp.status_code == 204
    assert await _journal_entries(client) == []


async def test_payroll_paid_requires_kernel_token(client, principal):
    resp = await client.post(
        "/internal/webhooks/payroll-paid",
        json={"org_id": principal.org_id, "payload": {"payroll_run_id": str(uuid.uuid4()), "amount_cents": 1000}},
    )
    assert resp.status_code == 401


async def test_a_till_sale_books_revenue_without_its_vat_and_money_where_it_went(client, kernel_auth_header, principal):
    # 1,160 with 16% VAT inside (160): 700 cash, 460 M-Pesa.
    resp = await client.post(
        "/internal/webhooks/invoice-paid",
        headers=kernel_auth_header,
        json={
            "org_id": principal.org_id,
            "payload": {
                "invoice_id": str(uuid.uuid4()),
                "invoice_number": "POS-VAT-1",
                "subtotal_cents": 116000,
                "tax_cents": 0,
                "vat_cents": 16000,
                "payments": [{"method": "cash", "amount_cents": 70000}, {"method": "mpesa", "amount_cents": 46000}],
                "lines": [],
            },
        },
    )
    assert resp.status_code == 204
    entry = (await _journal_entries(client))[0]
    assert entry["total_debit_cents"] == entry["total_credit_cents"] == 116000
    by = {line["account_id"]: line for line in entry["lines"]}
    assert by[await _account_id(client, "1010")]["debit_cents"] == 70000
    assert by[await _account_id(client, "1020")]["debit_cents"] == 46000
    assert by[await _account_id(client, "4000")]["credit_cents"] == 100000
    assert by[await _account_id(client, "2200")]["credit_cents"] == 16000


async def test_goods_received_book_stock_input_vat_and_what_is_owed(client, kernel_auth_header, principal):
    po_id = str(uuid.uuid4())
    body = {
        "org_id": principal.org_id,
        "payload": {"purchase_order_id": po_id, "po_number": "PO-1", "supplier_name": "Mumias", "supplier_invoice_no": "INV-77", "net_cents": 500000, "vat_cents": 80000},
    }
    assert (await client.post("/internal/webhooks/purchase-received", headers=kernel_auth_header, json=body)).status_code == 204
    entries = await _journal_entries(client)
    assert len(entries) == 1 and entries[0]["source"] == "inventory"
    by = {line["account_id"]: line for line in entries[0]["lines"]}
    assert by[await _account_id(client, "1400")]["debit_cents"] == 500000
    assert by[await _account_id(client, "1500")]["debit_cents"] == 80000
    assert by[await _account_id(client, "2000")]["credit_cents"] == 580000
    # Delivered twice, booked once.
    body["id"] = str(uuid.uuid4())
    await client.post("/internal/webhooks/purchase-received", headers=kernel_auth_header, json=body)
    assert len(await _journal_entries(client)) == 1


async def _post_paid(client, kernel_auth_header, principal, **payload):
    payload.setdefault("invoice_id", str(uuid.uuid4()))
    payload.setdefault("invoice_number", "T-1")
    payload.setdefault("lines", [])
    resp = await client.post(
        "/internal/webhooks/invoice-paid",
        headers=kernel_auth_header,
        json={"org_id": principal.org_id, "payload": payload},
    )
    assert resp.status_code == 204
    entry = (await _journal_entries(client))[0]
    assert entry["total_debit_cents"] == entry["total_credit_cents"]
    by = {}
    for line in entry["lines"]:
        acc = next(a["code"] for a in (await client.get("/accounts")).json() if a["id"] == line["account_id"])
        by[acc] = (line["debit_cents"], line["credit_cents"])
    return by


async def test_a_till_sale_with_a_rounding_line_and_card_balances(client, kernel_auth_header, principal):
    # Lines 990.10 incl. 136.57 VAT plus a -0.10 rounding line; 500 cash, 490 card.
    by = await _post_paid(
        client, kernel_auth_header, principal,
        subtotal_cents=99000, tax_cents=0, vat_cents=13657,
        payments=[{"method": "cash", "amount_cents": 50000}, {"method": "card", "amount_cents": 49000}],
    )
    assert by["1010"] == (50000, 0)
    assert by["1030"] == (49000, 0)
    assert by["4000"] == (0, 99000 - 13657)
    assert by["2200"] == (0, 13657)


async def test_payments_that_do_not_add_up_are_booked_as_cash(client, kernel_auth_header, principal):
    by = await _post_paid(
        client, kernel_auth_header, principal,
        subtotal_cents=10000, tax_cents=0, vat_cents=0,
        payments=[{"method": "mpesa", "amount_cents": 4000}],
    )
    assert by["1010"] == (10000, 0)
    assert "1020" not in by


async def test_a_till_refund_reverses_revenue_vat_and_cash(client, kernel_auth_header, principal):
    by = await _post_paid(
        client, kernel_auth_header, principal,
        subtotal_cents=-11600, tax_cents=0, vat_cents=-1600,
        payments=[{"method": "refund", "amount_cents": -11600}],
    )
    assert by["4000"] == (10000, 0)
    assert by["2200"] == (1600, 0)
    assert by["1010"] == (0, 11600)


async def test_a_credit_note_on_a_typed_invoice_reverses_its_vat(client, kernel_auth_header, principal):
    # Typed invoice: prices before tax, 16% on top; credited in full.
    by = await _post_paid(
        client, kernel_auth_header, principal,
        subtotal_cents=-10000, tax_cents=-1600, vat_cents=-1600,
        payments=[{"method": "refund", "amount_cents": -11600}],
    )
    assert by["4000"] == (10000, 0)
    assert by["2200"] == (1600, 0)
    assert by["1010"] == (0, 11600)


async def test_an_invoice_paid_by_bank_in_two_parts_lands_in_the_bank(client, kernel_auth_header, principal):
    by = await _post_paid(
        client, kernel_auth_header, principal,
        subtotal_cents=10000, tax_cents=1600, vat_cents=1600,
        payments=[{"method": "bank_transfer", "amount_cents": 6000}, {"method": "bank_transfer", "amount_cents": 5600}],
    )
    assert by["1030"] == (11600, 0)
    assert by["4000"] == (0, 10000)
    assert by["2200"] == (0, 1600)


async def test_paying_a_supplier_clears_what_is_owed_from_the_right_account(client, kernel_auth_header, principal):
    po_id = str(uuid.uuid4())
    received = {"org_id": principal.org_id, "payload": {"purchase_order_id": po_id, "po_number": "PO-2", "supplier_name": "Bidco", "net_cents": 100000, "vat_cents": 16000}}
    await client.post("/internal/webhooks/purchase-received", headers=kernel_auth_header, json=received)
    paid = {"org_id": principal.org_id, "payload": {"purchase_order_id": po_id, "po_number": "PO-2", "supplier_name": "Bidco", "amount_cents": 116000, "method": "mpesa", "reference": "SKD8XYZ"}}
    assert (await client.post("/internal/webhooks/purchase-paid", headers=kernel_auth_header, json=paid)).status_code == 204
    paid["id"] = str(uuid.uuid4())
    await client.post("/internal/webhooks/purchase-paid", headers=kernel_auth_header, json=paid)
    entries = await _journal_entries(client)
    assert len(entries) == 2
    pay = next(e for e in entries if e["source_ref"] == "paid:" + po_id)
    by = {line["account_id"]: line for line in pay["lines"]}
    assert by[await _account_id(client, "2000")]["debit_cents"] == 116000
    assert by[await _account_id(client, "1020")]["credit_cents"] == 116000
    assert "SKD8XYZ" in pay["memo"]


async def test_purchase_paid_requires_kernel_token(client, principal):
    resp = await client.post("/internal/webhooks/purchase-paid", json={"org_id": principal.org_id, "payload": {}})
    assert resp.status_code == 401


async def test_a_reversed_payment_and_a_repayment_are_separate_postings(client, kernel_auth_header, principal):
    """A credit sale paid, the payment reversed, then paid again: three
    postings for one invoice, each once, netting to one sale."""
    invoice_id = str(uuid.uuid4())

    async def paid(amount, posting_ref=None):
        payload = {
            "invoice_id": invoice_id,
            "invoice_number": "POS-CREDIT",
            "subtotal_cents": amount,
            "tax_cents": 0,
            "paid_amount_cents": amount,
            "payments": [{"method": "mpesa", "amount_cents": amount}],
            "lines": [],
        }
        if posting_ref:
            payload["posting_ref"] = posting_ref
        r = await client.post(
            "/internal/webhooks/invoice-paid",
            headers=kernel_auth_header,
            json={"org_id": principal.org_id, "payload": payload},
        )
        assert r.status_code == 204

    await paid(5000)
    await paid(-5000, f"{invoice_id}:reversed:p1")
    await paid(-5000, f"{invoice_id}:reversed:p1")  # delivered again: once
    await paid(5000)  # the invoice itself again: still once
    await paid(5000, f"{invoice_id}:p2")
    refs = sorted(e["source_ref"] for e in await _journal_entries(client) if e["source_ref"].startswith(invoice_id))
    assert refs == sorted([invoice_id, f"{invoice_id}:reversed:p1", f"{invoice_id}:p2"])
    mpesa = await _account_id(client, "1020")
    revenue = await _account_id(client, "4000")
    lines = [l for e in await _journal_entries(client) if e["source_ref"].startswith(invoice_id) for l in e["lines"]]
    net = lambda acct: sum(l["debit_cents"] - l["credit_cents"] for l in lines if l["account_id"] == acct)  # noqa: E731
    assert net(mpesa) == 5000 and net(revenue) == -5000


async def test_a_claim_payout_clears_owed_to_staff_or_books_a_shop_expense(client, kernel_auth_header, principal):
    async def paid(owed_booked, method=None):
        claim_id = str(uuid.uuid4())
        body = {
            "org_id": principal.org_id,
            "payload": {"claim_id": claim_id, "amount_cents": 250000, "currency": "KES", "owed_booked": owed_booked, "description": "fuel"},
        }
        if method:
            body["payload"]["method"] = method
        for _ in range(2):  # a repeat delivery posts once
            assert (await client.post("/internal/webhooks/claim-paid", headers=kernel_auth_header, json=body)).status_code == 204
        [entry] = [e for e in await _journal_entries(client) if e["source_ref"] == claim_id]
        return {line["account_id"]: line for line in entry["lines"]}

    lines = await paid(True)
    assert lines[await _account_id(client, "2150")]["debit_cents"] == 250000
    assert lines[await _account_id(client, "1010")]["credit_cents"] == 250000
    lines = await paid(False)
    assert lines[await _account_id(client, "6900")]["debit_cents"] == 250000
    # Paid by M-Pesa: out of M-Pesa, not the drawer (HR plan phase 1).
    lines = await paid(False, "mpesa")
    assert lines[await _account_id(client, "1020")]["credit_cents"] == 250000
    # Paid in USDC (People, through Flow): out of the USDC wallet, not the drawer.
    lines = await paid(False, "crypto")
    assert lines[await _account_id(client, "1050")]["credit_cents"] == 250000


async def test_a_treasury_usdc_payout_is_booked_once_and_reversed_if_refused(client, kernel_auth_header, principal):
    payout_id = str(uuid.uuid4())

    async def deliver(event_type, payload, n):
        body = {"id": f"evt-{payout_id}-{n}", "org_id": principal.org_id, "type": event_type, "payload": payload}
        assert (await client.post("/internal/webhooks/web3-payout", headers=kernel_auth_header, json=body)).status_code == 204

    sent = {"payout_id": payout_id, "amount": "100", "currency": "USDC", "kes_cents": 1295000, "reason": "Supplier 1042"}
    await deliver("web3.payout.sent", sent, 1)
    await deliver("web3.payout.sent", sent, 2)  # a repeat delivery posts once
    [entry] = [e for e in await _journal_entries(client) if e["source_ref"] == payout_id]
    lines = {line["account_id"]: line for line in entry["lines"]}
    assert lines[await _account_id(client, "6900")]["debit_cents"] == 1295000
    assert lines[await _account_id(client, "1050")]["credit_cents"] == 1295000

    # Refused later, at another rate: the reversal mirrors what was booked.
    await deliver("web3.payout.failed", {"payout_id": payout_id, "kes_cents": 1, "reason": "x"}, 3)
    [rev] = [e for e in await _journal_entries(client) if e["source_ref"] == f"{payout_id}:reversed"]
    lines = {line["account_id"]: line for line in rev["lines"]}
    assert lines[await _account_id(client, "1050")]["debit_cents"] == 1295000
    assert lines[await _account_id(client, "6900")]["credit_cents"] == 1295000


async def test_stock_counted_in_and_out_reach_the_books_at_cost(client, kernel_auth_header, principal):
    """Plan 20.2 #1: stock counted in without a purchase order is stock the
    owner put in (Dr Inventory, Cr Owner's Equity); counted out is a loss
    (Dr Stock losses, Cr Inventory). Delivered twice, booked once."""
    body = {"id": str(uuid.uuid4()), "org_id": principal.org_id,
            "payload": {"product_name": "Greek Yoghurt", "delta": 50, "value_cents": 3250000, "reason": "received"}}
    assert (await client.post("/internal/webhooks/stock-adjusted", headers=kernel_auth_header, json=body)).status_code == 204
    await client.post("/internal/webhooks/stock-adjusted", headers=kernel_auth_header, json=body)  # a retry
    out = {"id": str(uuid.uuid4()), "org_id": principal.org_id,
           "payload": {"product_name": "Greek Yoghurt", "delta": -2, "value_cents": -130000, "reason": "write_off"}}
    await client.post("/internal/webhooks/stock-adjusted", headers=kernel_auth_header, json=out)
    entries = await _journal_entries(client)
    assert len(entries) == 2
    lines = {}
    for e in entries:
        assert e["total_debit_cents"] == e["total_credit_cents"]
        for line in e["lines"]:
            lines.setdefault(line["account_id"], [0, 0])
            lines[line["account_id"]][0] += line["debit_cents"]
            lines[line["account_id"]][1] += line["credit_cents"]
    assert lines[await _account_id(client, "1400")] == [3250000, 130000]
    assert lines[await _account_id(client, "3000")] == [0, 3250000]
    assert lines[await _account_id(client, "5100")] == [130000, 0]


async def test_imported_opening_stock_and_its_undo_book_against_equity(client, kernel_auth_header, principal):
    """Opening stock brought in by an import is the owner's (Dr Inventory,
    Cr Owner's Equity); undoing the import reverses that, not a loss."""
    for value in (50000, -50000):
        body = {"id": str(uuid.uuid4()), "org_id": principal.org_id,
                "payload": {"product_name": "Sugar", "delta": value / 5000, "value_cents": value, "reason": "manual_adjustment", "opening": True}}
        assert (await client.post("/internal/webhooks/stock-adjusted", headers=kernel_auth_header, json=body)).status_code == 204
    lines = {}
    for e in await _journal_entries(client):
        for line in e["lines"]:
            lines.setdefault(line["account_id"], [0, 0])
            lines[line["account_id"]][0] += line["debit_cents"]
            lines[line["account_id"]][1] += line["credit_cents"]
    assert lines[await _account_id(client, "1400")] == [50000, 50000]
    assert lines[await _account_id(client, "3000")] == [50000, 50000]
    assert await _account_id(client, "5100") not in lines


async def test_payroll_with_payslips_books_gross_net_and_what_is_owed(client, kernel_auth_header, principal):
    """KES 100,000 gross (HR plan phase 2): Dr salaries 100,000 and the
    employer's 7,500; Cr cash the net, and PAYE, NSSF, SHIF, Housing Levy owed."""
    run = str(uuid.uuid4())
    payload = {
        "payroll_run_id": run, "amount_cents": 7_044_165, "currency": "KES", "gross_cents": 10_000_000,
        "paye_cents": 1_930_835, "nssf_cents": 600_000, "employer_nssf_cents": 600_000, "shif_cents": 275_000,
        "levy_cents": 150_000, "employer_levy_cents": 150_000,
    }
    r = await client.post("/internal/webhooks/payroll-paid", headers=kernel_auth_header, json={"org_id": principal.org_id, "payload": payload})
    assert r.status_code == 204
    [entry] = [e for e in await _journal_entries(client) if e["source_ref"] == run]
    assert entry["total_debit_cents"] == entry["total_credit_cents"] == 10_750_000
    by = {line["account_id"]: line for line in entry["lines"]}
    expect = {"6000": (10_000_000, 0), "6010": (750_000, 0), "1010": (0, 7_044_165), "2310": (0, 1_930_835),
              "2320": (0, 1_200_000), "2330": (0, 275_000), "2340": (0, 300_000)}
    for code, (debit, credit) in expect.items():
        line = by[await _account_id(client, code)]
        assert (line["debit_cents"], line["credit_cents"]) == (debit, credit), code


async def test_an_advance_is_owed_by_staff_until_payroll_takes_it_back(client, kernel_auth_header, principal):
    adv = str(uuid.uuid4())
    body = {"org_id": principal.org_id, "payload": {"advance_id": adv, "amount_cents": 3_000_000, "currency": "KES", "method": "mpesa"}}
    for _ in range(2):  # a repeat delivery books once
        assert (await client.post("/internal/webhooks/advance-paid", headers=kernel_auth_header, json=body)).status_code == 204
    [entry] = [e for e in await _journal_entries(client) if e["source_ref"] == adv]
    by = {line["account_id"]: line for line in entry["lines"]}
    assert by[await _account_id(client, "1210")]["debit_cents"] == 3_000_000
    assert by[await _account_id(client, "1020")]["credit_cents"] == 3_000_000  # out of M-Pesa

    run = str(uuid.uuid4())
    payload = {"payroll_run_id": run, "amount_cents": 4_000_000, "currency": "KES", "gross_cents": 5_000_000, "advance_cents": 1_000_000}
    await client.post("/internal/webhooks/payroll-paid", headers=kernel_auth_header, json={"org_id": principal.org_id, "payload": payload})
    [entry] = [e for e in await _journal_entries(client) if e["source_ref"] == run]
    assert entry["total_debit_cents"] == entry["total_credit_cents"] == 5_000_000
    by = {line["account_id"]: line for line in entry["lines"]}
    assert by[await _account_id(client, "1210")]["credit_cents"] == 1_000_000


async def test_a_trip_settles_its_advance(client, kernel_auth_header, principal):
    """Spending plan part B: 10,000 up front, 7,000 spent. Given back in cash:
    Dr 6900 7,000 + Dr cash 3,000 / Cr 1210 10,000. Off pay: only the 7,000
    leaves 1210. Overspent: the rest comes out of M-Pesa."""
    async def settle(advance, spent, method):
        ref = str(uuid.uuid4())
        payload = {"request_id": ref, "advance_cents": advance, "spent_cents": spent, "method": method, "description": "Nakuru"}
        for _ in range(2):  # a repeat delivery books once
            r = await client.post("/internal/webhooks/trip-settled", headers=kernel_auth_header,
                                  json={"org_id": principal.org_id, "payload": payload})
            assert r.status_code == 204
        [entry] = [e for e in await _journal_entries(client) if e["source_ref"] == ref]
        assert entry["total_debit_cents"] == entry["total_credit_cents"]
        return {line["account_id"]: (line["debit_cents"], line["credit_cents"]) for line in entry["lines"]}

    by = await settle(1_000_000, 700_000, "cash")
    assert by[await _account_id(client, "6900")] == (700_000, 0)
    assert by[await _account_id(client, "1010")] == (300_000, 0)
    assert by[await _account_id(client, "1210")] == (0, 1_000_000)
    by = await settle(1_000_000, 700_000, "payroll")
    assert by[await _account_id(client, "1210")] == (0, 700_000) and len(by) == 2
    by = await settle(1_000_000, 1_200_000, "mpesa")
    assert by[await _account_id(client, "1020")] == (0, 200_000)
async def test_petty_cash_and_till_payouts_reach_the_books(client, kernel_auth_header, principal):
    """Spending plan part C: a top-up moves money into 1040 Petty cash; a
    short count is a shop expense; a till payout comes out of 1010 Cash."""
    async def post(path, payload):
        r = await client.post(path, headers=kernel_auth_header, json={"org_id": principal.org_id, "payload": payload})
        assert r.status_code == 204

    async def lines(ref):
        [entry] = [e for e in await _journal_entries(client) if e["source_ref"] == ref]
        return {line["account_id"]: (line["debit_cents"], line["credit_cents"]) for line in entry["lines"]}

    top, short = str(uuid.uuid4()), str(uuid.uuid4())
    await post("/internal/webhooks/petty-cash-moved", {"move_id": top, "kind": "top_up", "amount_cents": 1_000_000, "method": "mpesa"})
    by = await lines(top)
    assert by[await _account_id(client, "1040")] == (1_000_000, 0) and by[await _account_id(client, "1020")] == (0, 1_000_000)
    await post("/internal/webhooks/petty-cash-moved", {"move_id": short, "kind": "count", "amount_cents": -5_000})
    by = await lines(short)
    assert by[await _account_id(client, "6900")] == (5_000, 0) and by[await _account_id(client, "1040")] == (0, 5_000)
    out = str(uuid.uuid4())
    for _ in range(2):  # a repeat books once
        await post("/internal/webhooks/till-paid-out", {"paid_out_id": out, "amount_cents": 1_500, "description": "Water"})
    by = await lines(f"paidout-{out}")
    assert by[await _account_id(client, "1010")] == (0, 1_500)


async def test_a_paid_donation_is_income_under_donations(client, kernel_auth_header, principal):
    resp = await client.post(
        "/internal/webhooks/invoice-paid",
        headers=kernel_auth_header,
        json={
            "org_id": principal.org_id,
            "payload": {
                "invoice_id": str(uuid.uuid4()),
                "invoice_number": "WEB-D1A2B3C4D",
                "channel": "donation",
                "subtotal_cents": 100000,
                "tax_cents": 0,
                "vat_cents": 0,
                "payments": [{"method": "card", "amount_cents": 100000}],
                "lines": [],
            },
        },
    )
    assert resp.status_code == 204
    entry = (await _journal_entries(client))[0]
    by_account = {line["account_id"]: line for line in entry["lines"]}
    assert by_account[await _account_id(client, "4900")]["credit_cents"] == 100000
    assert by_account[await _account_id(client, "1030")]["debit_cents"] == 100000
    assert await _account_id(client, "4000") not in by_account

async def test_rent_paid_to_a_landlord_is_money_out_once(client, kernel_auth_header, principal):
    body = {
        "id": str(uuid.uuid4()),
        "org_id": principal.org_id,
        "payload": {"payout_id": str(uuid.uuid4()), "landlord_name": "Mzee Kamau", "month": "2026-11",
                    "amount_cents": 5_175_001, "method": "mpesa"},
    }
    for _ in range(2):
        assert (await client.post("/internal/webhooks/landlord-paid", headers=kernel_auth_header, json=body)).status_code == 204
    entries = [e for e in await _journal_entries(client) if e["source"] == "properties"]
    assert len(entries) == 1
    by_account = {line["account_id"]: line for line in entries[0]["lines"]}
    assert by_account[await _account_id(client, "5200")]["debit_cents"] == 5_175_001
    assert by_account[await _account_id(client, "1020")]["credit_cents"] == 5_175_001


async def test_a_wages_payout_books_salary_and_its_reversal_mirrors_it(client, kernel_auth_header, principal):
    payout_id = str(uuid.uuid4())

    async def deliver(event_type, payload, n):
        body = {"id": f"evt-w-{payout_id}-{n}", "org_id": principal.org_id, "type": event_type, "payload": payload}
        assert (await client.post("/internal/webhooks/web3-payout", headers=kernel_auth_header, json=body)).status_code == 204

    await deliver("web3.payout.sent", {"payout_id": payout_id, "amount": "50", "currency": "USDC", "kes_cents": 647000, "category": "wages"}, 1)
    [entry] = [e for e in await _journal_entries(client) if e["source_ref"] == payout_id]
    lines = {line["account_id"]: line for line in entry["lines"]}
    assert lines[await _account_id(client, "6000")]["debit_cents"] == 647000
    await deliver("web3.payout.failed", {"payout_id": payout_id}, 2)
    [rev] = [e for e in await _journal_entries(client) if e["source_ref"] == f"{payout_id}:reversed"]
    lines = {line["account_id"]: line for line in rev["lines"]}
    assert lines[await _account_id(client, "6000")]["credit_cents"] == 647000
    assert lines[await _account_id(client, "1050")]["debit_cents"] == 647000


async def test_money_that_arrived_on_its_own_is_booked_once_as_what_the_business_says(client, kernel_auth_header, principal):
    body = {"id": "evt-dep-1", "org_id": principal.org_id, "type": "web3.deposit.booked",
            "payload": {"deposit_id": "d1", "tx_id": "TX-OWNER-1", "amount": "100", "currency": "USDC", "kes_cents": 1294000, "category": "owner"}}
    for n in range(2):
        body["id"] = f"evt-dep-{n}"  # even a new event id for the same deposit posts once
        assert (await client.post("/internal/webhooks/web3-deposit", headers=kernel_auth_header, json=body)).status_code == 204
    [entry] = [e for e in await _journal_entries(client) if e["source_ref"] == "deposit:TX-OWNER-1"]
    lines = {line["account_id"]: line for line in entry["lines"]}
    assert lines[await _account_id(client, "1050")]["debit_cents"] == 1294000
    assert lines[await _account_id(client, "3000")]["credit_cents"] == 1294000
