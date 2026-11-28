"""Flow adapter: the business's USDC wallet, through Flow's Partner API
(`flow/api/src/routes/partners.ts`, mounted at `/api/v1/partners`, an
`x-api-key` header). Same paths and 202-pending semantics as the legacy
`acyn_wallet.py` (Flow's partner API was ported from it), which stays
untouched; this is a copy, not a subclass, because Flow's `/balance`
answers one currency at a time and its errors carry a message worth
showing.

Flow custodies (Turnkey), reads chains (Alchemy) and runs fiat rails
(Bridge) itself. Friday holds only the partner key: it never signs.

Config: `api_key` (a Flow partner key, `pk_live_...`), optional
`base_url` (default Flow's production API).
"""

import httpx

from .base import WalletProvider

DEFAULT_BASE_URL = "https://api.truebell.io"
PREFIX = "/api/v1/partners"
# The treasury is a USDC treasury: one /balance call per network, so a
# refresh stays well inside Flow's 60-requests-per-5-minutes partner limit.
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
        return info

    async def get_balance(self, network: str | None = None, token: str | None = None) -> dict:
        """Acyn's shape (`{"network", "balances": [{currency, balance}]}`)
        so apps/web3's refresh reads both alike. No token: the network's
        USDC, when Flow lists USDC there."""
        tokens = [token] if token else [c for c in self._currencies.get(network or "", []) if c == TREASURY_CURRENCY]
        balances = []
        for t in tokens:
            params = {k: v for k, v in {"network": network, "token": t}.items() if v}
            r = await self._call("GET", "/balance", params=params)
            balances.append({"currency": r.get("currency", t), "balance": r.get("balance", "0"), "address": r.get("address", "")})
        return {"network": network, "balances": balances}

    async def request_payout(self, to_address: str, currency: str, amount: str, network: str, reason: str) -> dict:
        """Never moves money here: Flow queues it for approval (202,
        pending). Flow's org-scoped keys are receive-only for now, so
        payouts need a treasury (Sender) key; Flow's 400 says so."""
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
