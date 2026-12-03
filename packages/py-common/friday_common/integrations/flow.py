"""Flow adapter: the business's own wallet, through Flow's Business API
(`/api/v1/business`, an `x-api-key` header with the key the business
claims in Flow Business). Not the Partner API (`/api/v1/partners`): that
one is for treasury Sender keys, and Flow refuses business keys' sends there. Same paths and 202-pending semantics as the legacy
`acyn_wallet.py` (Flow's partner API was ported from it), which stays
untouched; this is a copy, not a subclass, because Flow's `/balance`
answers one currency at a time and its errors carry a message worth
showing.

Flow custodies (Turnkey), reads chains (Alchemy) and runs fiat rails
(Bridge) itself. Friday holds only the partner key: it never signs.

Config: `api_key` (a Flow Business API key, `pk_live_...`), optional
`base_url` (default Flow's production API).
"""

import httpx

from .base import WalletProvider

DEFAULT_BASE_URL = "https://api.truebell.io"
PREFIX = "/api/v1/business"
# Each network's USDC and native coin: two /balance calls per network keeps a
# refresh well inside Flow's 60-requests-per-5-minutes limit.
TREASURY_CURRENCY = "USDC"


class FlowError(Exception):
    """Flow said no (or couldn't be reached). `status` is Flow's HTTP
    status (0 when unreachable); the message is Flow's own words."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class FlowProvider(WalletProvider):
    key = "flow"

    def __init__(self, config: dict):
        self.api_key = config["api_key"]
        # `or`: the settings form saves an untouched optional field as "".
        self.base_url = (config.get("base_url") or DEFAULT_BASE_URL).rstrip("/")
        self._currencies: dict[str, list[str]] = {}
        self._native: dict[str, str] = {}

    async def _call(self, method: str, path: str, **kwargs) -> dict:
        try:
            async with httpx.AsyncClient(timeout=10.0, base_url=self.base_url) as client:
                resp = await client.request(method, PREFIX + path, headers={"x-api-key": self.api_key}, **kwargs)
        except httpx.HTTPError as exc:
            raise FlowError(0, f"Could not reach Flow: {exc.__class__.__name__}") from exc
        if resp.status_code >= 400:
            try:
                message = resp.json()["error"]["message"]
            except (ValueError, KeyError, TypeError):
                message = f"Flow answered {resp.status_code}"
            if resp.status_code in (401, 403):
                message = f"Flow refused the API key: {message}"
            raise FlowError(resp.status_code, message)
        return resp.json()

    async def get_wallet_info(self) -> dict:
        info = await self._call("GET", "/wallet-info")
        self._currencies = {n["network"]: n.get("supportedCurrencies", []) for n in info.get("networks", [])}
        self._native = {n["network"]: n.get("nativeSymbol", "") for n in info.get("networks", [])}
        return info

    async def get_balance(self, network: str | None = None, token: str | None = None) -> dict:
        """Acyn's shape (`{"network", "balances": [{currency, balance}]}`)
        so apps/web3's refresh reads both alike. No token: the network's
        USDC (when Flow lists it) and native coin. The balance is the
        wallet's real one (`walletBalance`); Flow's `balance` is only what
        came in through the API, so it is the fallback when Flow can't read
        the chain (non-EVM networks today)."""
        listed = self._currencies.get(network or "", [])
        wanted = {TREASURY_CURRENCY, self._native.get(network or "", "")}
        tokens = [token] if token else [c for c in listed if c in wanted]
        balances = []
        for t in tokens:
            params = {k: v for k, v in {"network": network, "token": t}.items() if v}
            r = await self._call("GET", "/balance", params=params)
            real = r.get("walletBalance")
            balances.append(
                {"currency": r.get("currency", t), "balance": real if real is not None else r.get("balance", "0"), "address": r.get("address", "")}
            )
        return {"network": network, "balances": balances}

    async def request_payout(self, to_address: str, currency: str, amount: str, network: str, reason: str) -> dict:
        """Flow sends it from the business's wallet at once when the owner
        turned on automatic payouts in Flow Business and it fits the
        limits (202, pending until on chain); otherwise Flow's 422 says
        why. Stablecoins only (USDC, USDT, EURC, PYUSD)."""
        body = {"toAddress": to_address, "currency": currency, "amount": amount, "network": network, "reason": reason}
        return await self._call("POST", "/send", json=body)

    async def get_payout_status(self, payout_id: str) -> dict:
        """Flow says pending/approved/rejected, with `txHash` once it is
        on chain; "approved" with a hash is reported as "confirmed", the
        word Minions' payroll waits for."""
        result = await self._call("GET", f"/send/{payout_id}")
        if result.get("status") == "approved" and result.get("txHash"):
            result = {**result, "status": "confirmed"}
        return result

    async def submit_credit_transfer(self, message: dict) -> dict:
        return await self._call("POST", "/credit-transfer", json=message)

    async def get_credit_transfer_status(self, transfer_id: str) -> dict:
        return await self._call("GET", f"/credit-transfer/{transfer_id}")

    # --- Payment requests (Flow's Business API, 2026-12-03) ---------------

    async def create_payment_request(
        self, network: str, currency: str, amount: str, reference: str, description: str = "", expires_in_minutes: int = 15
    ) -> dict:
        """"Pay exactly this to this address": Flow adds a tiny unique tag
        to `amount` (2 decimals), so its `amount` is what the payer sends;
        `paymentUri` is an EIP-681 link for a QR code. The same `reference`
        returns the same request, so a retried call never asks twice."""
        body = {"network": network, "currency": currency, "amount": amount, "reference": reference, "expiresInMinutes": expires_in_minutes}
        if description:
            body["description"] = description[:200]
        return await self._call("POST", "/payment-requests", json=body)

    async def get_payment_request(self, request_id: str) -> dict:
        """status: pending, paid (paidTxId), expired or cancelled."""
        return await self._call("GET", f"/payment-requests/{request_id}")

    async def cancel_payment_request(self, request_id: str) -> dict:
        return await self._call("POST", f"/payment-requests/{request_id}/cancel")

    async def get_prices(self, symbols: str = "USDC") -> dict:
        """USD from CoinGecko; KES derived from its exchange rates (`usdKes`), as Flow labels it."""
        return await self._call("GET", "/prices", params={"symbols": symbols})

    async def get_history(self, network: str) -> list[dict]:
        """Deposits Flow recorded to this wallet on `network` (newest first):
        txId, amount, currency, createdAt, and paymentRequestId when one
        paid a payment request (a till sale, an invoice)."""
        return (await self._call("GET", "/balance/history", params={"network": network})).get("transfers", [])
