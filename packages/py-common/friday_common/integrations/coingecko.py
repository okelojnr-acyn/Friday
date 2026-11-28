"""CoinGecko adapter: crypto prices and trending coins for apps/web3's
Market page (`/market/*`). Works with no key at all; an org's `coingecko`
config is mostly its `watchlist`, plus an optional `api_key` and `plan`:

- Demo key (free, the default plan): https://api.coingecko.com/api/v3
  with header `x-cg-demo-api-key`;
- Pro key (paid): https://pro-api.coingecko.com/api/v3 with
  `x-cg-pro-api-key`.

One in-process cache serves every business on this server: 5 minutes per
(coin ids, currency) and for trending, so a Market page view costs about
0 CoinGecko calls. When CoinGecko is rate-limiting (429) or down (5xx,
unreachable), the last good answer is served instead (each coin keeps
CoinGecko's own `last_updated_at`, so the page can say how old); with
nothing cached yet that is `MarketDataUnavailable`, which the app turns
into a 503.
"""

import time

import httpx

from .base import MarketDataProvider

PUBLIC_API_BASE = "https://api.coingecko.com/api/v3"
PRO_API_BASE = "https://pro-api.coingecko.com/api/v3"

DEFAULT_WATCHLIST = ["bitcoin", "ethereum", "solana"]
CACHE_TTL = 300.0

# key -> (monotonic time fetched, value). Shared by every org in the
# process; prices don't depend on whose key fetched them.
# shortcut: per process and unbounded (one entry per distinct watchlist),
# move to Redis or a table if there are ever many app processes or orgs.
_cache: dict[tuple, tuple[float, object]] = {}


class MarketDataUnavailable(Exception):
    """CoinGecko can't answer right now and nothing is cached yet."""


class CoinGeckoProvider(MarketDataProvider):
    def __init__(self, config: dict | None = None):
        config = config or {}
        self.api_key = config.get("api_key") or ""
        self.pro = bool(self.api_key) and config.get("plan") == "pro"
        self.base_url = PRO_API_BASE if self.pro else PUBLIC_API_BASE
        self.watchlist: list[str] = config.get("watchlist") or DEFAULT_WATCHLIST

    def _headers(self) -> dict:
        if not self.api_key:
            return {}
        return {"x-cg-pro-api-key" if self.pro else "x-cg-demo-api-key": self.api_key}

    async def _cached(self, key: tuple, path: str, params: dict | None = None):
        hit = _cache.get(key)
        if hit and time.monotonic() - hit[0] < CACHE_TTL:
            return hit[1]
        try:
            async with httpx.AsyncClient(timeout=10.0, base_url=self.base_url) as client:
                resp = await client.get(path, params=params, headers=self._headers())
        except httpx.HTTPError as exc:
            return self._stale(hit, f"CoinGecko is unreachable ({exc.__class__.__name__})")
        if resp.status_code == 429 or resp.status_code >= 500:
            return self._stale(hit, "CoinGecko is busy right now; try again in a minute")
        if resp.status_code in (401, 403):
            raise MarketDataUnavailable(
                "CoinGecko refused the API key: check the key and its plan (Demo or Pro) in Apps & integrations"
            )
        resp.raise_for_status()
        value = resp.json()
        _cache[key] = (time.monotonic(), value)
        return value

    @staticmethod
    def _stale(hit, message: str):
        if hit:
            return hit[1]
        raise MarketDataUnavailable(message)

    async def get_prices(self, coin_ids: list[str], vs_currency: str = "usd") -> dict:
        ids = ",".join(sorted({c.strip() for c in coin_ids if c.strip()}))
        if not ids:
            return {}
        return await self._cached(
            ("price", ids, vs_currency),
            "/simple/price",
            {"ids": ids, "vs_currencies": vs_currency, "include_24hr_change": "true", "include_last_updated_at": "true"},
        )

    async def get_trending(self) -> list[dict]:
        return (await self._cached(("trending",), "/search/trending")).get("coins", [])
