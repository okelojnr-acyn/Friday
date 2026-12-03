"""Exercises apps/web3 against a FakeProvider standing in for Acyn
Wallet's real Partner API -- these tests never make a network call, and
never hit the real wallet-api.acyninnovation.com. Response shapes here
mirror the real Acyn Wallet API (C:/dev/acyn-wallet/api/src/routes/
partners.ts and masterWalletService.ts/iso20022CreditTransferService.ts)
closely enough that AcynWalletProvider's real implementation is the thing
actually exercised by `app.main`'s call sites -- only the HTTP transport
is faked.
"""

from app import main


class FakeProvider:
    def __init__(self, config):
        self.config = config

    async def get_wallet_info(self):
        return {"address": "0xTREASURY", "defaultNetwork": "base-sepolia", "networks": [{"network": "base-sepolia"}]}

    async def get_balance(self, network=None, token=None):
        return {"network": network, "balances": [{"currency": "ETH", "balance": "0.5"}]}

    async def request_payout(self, to_address, currency, amount, network, reason):
        return {
            "id": "send-1",
            "status": "pending",
            "toAddress": to_address,
            "currency": currency,
            "amount": amount,
            "network": network,
            "reason": reason,
        }

    async def get_payout_status(self, payout_id):
        return {"id": payout_id, "status": "approved"}

    async def submit_credit_transfer(self, message):
        return {"id": "ct-1", "status": "PDNG", "currency": "USD", "amount": "100"}

    async def get_credit_transfer_status(self, transfer_id):
        return {"id": transfer_id, "status": "ACSC"}


async def _fake_config(org_id, provider):
    return {"api_key": "pk_test_123"}


def _connect(monkeypatch):
    monkeypatch.setattr(main, "get_integration_config", _fake_config)
    monkeypatch.setattr(main, "AcynWalletProvider", FakeProvider)
    monkeypatch.setattr(main, "FlowProvider", FakeProvider)


async def test_refresh_wallets_upserts_cached_balance(client, monkeypatch):
    _connect(monkeypatch)
    resp = await client.post("/wallets/refresh")
    assert resp.status_code == 200
    wallets = resp.json()
    assert len(wallets) == 1
    assert wallets[0]["network"] == "base-sepolia"
    assert wallets[0]["balance"] == "0.5"

    listed = (await client.get("/wallets")).json()
    assert len(listed) == 1


async def test_payout_requires_a_connected_provider(client, monkeypatch):
    async def _empty_config(org_id, provider):
        return {}

    monkeypatch.setattr(main, "get_integration_config", _empty_config)
    resp = await client.post(
        "/transactions/payout",
        json={"to_address": "0xabc", "currency": "ETH", "amount": "1", "network": "base-sepolia"},
    )
    assert resp.status_code == 400


async def test_request_payout_creates_pending_transaction_then_polls_status(client, monkeypatch):
    _connect(monkeypatch)
    resp = await client.post(
        "/transactions/payout",
        json={
            "to_address": "0xabc",
            "currency": "ETH",
            "amount": "1",
            "network": "base-sepolia",
            "reason": "vendor payment",
        },
    )
    assert resp.status_code == 201
    txn = resp.json()
    assert txn["kind"] == "payout"
    assert txn["status"] == "pending"
    assert txn["external_id"] == "send-1"

    refreshed = await client.post(f"/transactions/{txn['id']}/refresh-status")
    assert refreshed.json()["status"] == "approved"


async def test_submit_credit_transfer_creates_transaction(client, monkeypatch):
    _connect(monkeypatch)
    resp = await client.post(
        "/transactions/credit-transfer", json={"message": {"GrpHdr": {"MsgId": "m1"}, "CdtTrfTxInf": {}}}
    )
    assert resp.status_code == 201
    txn = resp.json()
    assert txn["kind"] == "credit_transfer"
    assert txn["status"] == "PDNG"
    assert txn["external_id"] == "ct-1"


def _connected(monkeypatch, *providers):
    """Only `providers` are connected; each fake records which one built it."""

    async def config(org_id, provider):
        return {"api_key": f"key-{provider}"} if provider in providers else {}

    class Flow(FakeProvider):
        key = "flow"

    monkeypatch.setattr(main, "get_integration_config", config)
    monkeypatch.setattr(main, "FlowProvider", Flow)
    monkeypatch.setattr(main, "AcynWalletProvider", FakeProvider)


async def test_flow_is_used_when_connected_even_with_acyn_too(client, monkeypatch):
    _connected(monkeypatch, "flow", "acyn_wallet")
    assert (await client.get("/wallets/provider")).json() == {"provider": "flow"}
    wallets = (await client.post("/wallets/refresh")).json()
    assert wallets[0]["provider"] == "flow"


async def test_acyn_wallet_only_when_it_is_the_one_connected(client, monkeypatch):
    _connected(monkeypatch, "acyn_wallet")
    assert (await client.get("/wallets/provider")).json() == {"provider": "acyn_wallet"}


async def test_no_wallet_connected(client, monkeypatch):
    _connected(monkeypatch)
    assert (await client.get("/wallets/provider")).json() == {"provider": None}
    resp = await client.post("/wallets/refresh")
    assert resp.status_code == 400
    assert "Flow is not connected" in resp.json()["detail"]


async def test_a_flow_refusal_is_its_message_not_a_500(client, monkeypatch):
    from friday_common.integrations import FlowError

    class Refusing(FakeProvider):
        async def request_payout(self, *a, **kw):
            raise FlowError(400, "Org-scoped API keys are receive-only in this release.")

    _connected(monkeypatch, "flow")
    monkeypatch.setattr(main, "FlowProvider", Refusing)
    resp = await client.post(
        "/transactions/payout", json={"to_address": "0xabc", "currency": "USDC", "amount": "1", "network": "base"}
    )
    assert resp.status_code == 400
    assert "receive-only" in resp.json()["error"]


async def test_networks_list_the_wallets_own_networks(client, monkeypatch):
    class Flow(FakeProvider):
        async def get_wallet_info(self):
            return {"networks": [{"network": "mainnet", "displayName": "Ethereum", "supportedCurrencies": ["ETH", "USDC"]}]}

    _connect(monkeypatch)
    monkeypatch.setattr(main, "FlowProvider", Flow)
    resp = await client.get("/wallets/networks")
    assert resp.status_code == 200
    assert resp.json() == [{"network": "mainnet", "display_name": "Ethereum", "currencies": ["ETH", "USDC"]}]


async def test_a_blank_payout_reason_gets_a_default(client, monkeypatch):
    _connect(monkeypatch)
    resp = await client.post(
        "/transactions/payout", json={"to_address": " 0xabc ", "currency": "USDC", "amount": "1", "network": "base"}
    )
    assert resp.status_code == 201
    assert resp.json()["reason"] == "Payout from Friday"
    assert resp.json()["to_address"] == "0xabc"


async def test_bulk_payouts_send_each_row_and_one_refusal_does_not_stop_the_rest(client, monkeypatch):
    from friday_common.integrations import FlowError

    class Picky(FakeProvider):
        async def request_payout(self, to_address, currency, amount, network, reason):
            if to_address == "0xbad":
                raise FlowError(422, "This payout is above the business's limit of 100 per payout.")
            return await super().request_payout(to_address, currency, amount, network, reason)

    _connect(monkeypatch)
    monkeypatch.setattr(main, "FlowProvider", Picky)
    rows = [{"to_address": "0xa", "amount": "5"}, {"to_address": "0xbad", "amount": "500"}, {"to_address": "0xc", "amount": "7", "reason": "Rent"}]
    resp = await client.post("/transactions/payouts/bulk", json={"network": "base", "currency": "USDC", "rows": rows})
    assert resp.status_code == 200
    body = resp.json()
    assert (body["sent"], body["failed"]) == (2, 1)
    assert [r["ok"] for r in body["results"]] == [True, False, True]
    assert "limit" in body["results"][1]["error"]
    assert body["results"][2]["transaction"]["reason"] == "Rent"
    assert len((await client.get("/transactions")).json()) == 2


async def test_receive_gives_the_address_and_a_qr(client, monkeypatch):
    _connect(monkeypatch)
    await client.post("/wallets/refresh")
    resp = await client.get("/wallets/receive", params={"network": "base-sepolia"})
    assert resp.status_code == 200
    assert resp.json()["address"] == "0xTREASURY" and resp.json()["qr_svg"].startswith("<svg")
    assert (await client.get("/wallets/receive", params={"network": "nowhere"})).status_code == 404


async def test_payment_request_returns_flows_exact_amount_and_a_qr(client, monkeypatch):
    class Flow(FakeProvider):
        key = "flow"

        async def create_payment_request(self, network, currency, amount, reference, description="", expires_in_minutes=15):
            assert reference.startswith("web3:") and currency == "USDC"
            return {"id": "pr-1", "address": "0xT", "amount": amount + "0417", "paymentUri": "ethereum:0xUSDC@8453/transfer?address=0xT&uint256=1"}

    _connect(monkeypatch)
    monkeypatch.setattr(main, "FlowProvider", Flow)
    resp = await client.post("/wallets/requests", json={"network": "base", "currency": "usdc", "amount": "25.00"})
    assert resp.status_code == 201
    assert resp.json()["amount"] == "25.000417" and resp.json()["qr_svg"].startswith("<svg")


async def test_rates_come_from_flow_and_are_empty_without_it(client, monkeypatch):
    class Flow(FakeProvider):
        key = "flow"

        async def get_prices(self, symbols="USDC"):
            return {"prices": [{"symbol": "USDC", "usd": 1.0, "kes": 129.5}], "usdKes": 129.5}

    _connect(monkeypatch)
    assert (await client.get("/wallets/rates")).json() == {"rates": {}, "usdKes": None}
    monkeypatch.setattr(main, "FlowProvider", Flow)
    assert (await client.get("/wallets/rates")).json() == {"rates": {"USDC": {"usd": 1.0, "kes": 129.5}}, "usdKes": 129.5}


async def test_incoming_lists_only_money_that_arrived_on_its_own_and_books_it_once(client, monkeypatch):
    class Flow(FakeProvider):
        key = "flow"

        async def get_prices(self, symbols="USDC"):
            return {"prices": [{"symbol": "USDC", "usd": 1.0, "kes": 129.4}], "usdKes": 129.4}

        async def get_history(self, network):
            return [
                {"txId": "TX-SALE", "amount": "25.000417", "currency": "USDC", "createdAt": "2026-12-03T10:00:00Z", "paymentRequestId": "pr-1"},
                {"txId": "TX-OWN", "amount": "500", "currency": "USDC", "createdAt": "2026-12-03T09:00:00Z", "paymentRequestId": None},
            ]

    _connect(monkeypatch)
    monkeypatch.setattr(main, "FlowProvider", Flow)
    await client.post("/wallets/refresh")
    rows = (await client.get("/wallets/incoming")).json()
    assert [r["tx_id"] for r in rows] == ["TX-OWN"]  # the till/invoice payment is already in the books

    r = await client.post("/wallets/incoming/book", json={"tx_id": "TX-OWN", "network": "base-sepolia", "category": "owner"})
    assert r.status_code == 201 and r.json()["kind"] == "deposit" and r.json()["amount"] == "500"
    assert (await client.get("/wallets/incoming")).json() == []
    again = await client.post("/wallets/incoming/book", json={"tx_id": "TX-OWN", "network": "base-sepolia", "category": "owner"})
    assert again.status_code == 404
    paid_sale = await client.post("/wallets/incoming/book", json={"tx_id": "TX-SALE", "network": "base-sepolia", "category": "sale"})
    assert paid_sale.status_code == 404
