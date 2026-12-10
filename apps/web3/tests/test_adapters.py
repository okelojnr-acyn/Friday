"""The Flow and CoinGecko adapters against a fake HTTP transport: no
network, no database."""

import httpx
import pytest
from friday_common.integrations import coingecko, flow
from friday_common.integrations.coingecko import CoinGeckoProvider, MarketDataUnavailable
from friday_common.integrations.flow import FlowError, FlowProvider

RealClient = httpx.AsyncClient


def _serve(monkeypatch, handler):
    """Every httpx.AsyncClient answers from `handler`; returns the requests."""
    seen: list[httpx.Request] = []

    def record(request):
        seen.append(request)
        return handler(request)

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: RealClient(transport=httpx.MockTransport(record), **kw))
    return seen


@pytest.fixture(autouse=True)
def _empty_cache():
    coingecko._cache.clear()


# --- Flow ---------------------------------------------------------------


async def test_flow_reads_real_wallet_balances_from_the_business_api(monkeypatch):
    def handler(req):
        assert req.headers["x-api-key"] == "pk_live_x"
        if req.url.path == "/api/v1/business/wallet-info":
            return httpx.Response(200, json={"address": "0xT", "networks": [
                {"network": "base", "nativeSymbol": "ETH", "supportedCurrencies": ["ETH", "USDC", "EURC"]},
                {"network": "solana", "nativeSymbol": "SOL", "supportedCurrencies": ["SOL"]},
            ]})
        assert req.url.path == "/api/v1/business/balance"
        token = req.url.params["token"]
        if token == "USDC":  # the wallet's real balance wins over "received through the API"
            return httpx.Response(200, json={"currency": "USDC", "address": "0xB", "balance": "1", "walletBalance": "12.5"})
        # Flow can't read this chain yet: falls back to Flow's own figure
        return httpx.Response(200, json={"currency": token, "address": "0xB", "balance": "0.2", "walletBalance": None})

    seen = _serve(monkeypatch, handler)
    p = FlowProvider({"api_key": "pk_live_x", "base_url": ""})
    assert p.base_url == flow.DEFAULT_BASE_URL
    await p.get_wallet_info()
    assert await p.get_balance(network="base") == {
        "network": "base",
        "balances": [
            {"currency": "ETH", "balance": "0.2", "address": "0xB"},
            {"currency": "USDC", "balance": "12.5", "address": "0xB"},
        ],
    }
    assert [b["currency"] for b in (await p.get_balance(network="solana"))["balances"]] == ["SOL"]
    assert str(seen[0].url).startswith("https://wallet-api.fridayhost.dev/api/v1/business/")
    assert not any("/partners/" in str(r.url) for r in seen)


async def test_flow_payout_on_chain_reads_as_confirmed(monkeypatch):
    _serve(monkeypatch, lambda req: httpx.Response(200, json={"id": "s1", "status": "approved", "txHash": "0xH"}))
    assert (await FlowProvider({"api_key": "k"}).get_payout_status("s1"))["status"] == "confirmed"


async def test_flow_errors_carry_flows_message(monkeypatch):
    _serve(monkeypatch, lambda req: httpx.Response(
        422, json={"error": {"code": "BUSINESS_RULE", "message": "Amount exceeds your available balance."}}))
    with pytest.raises(FlowError) as err:
        await FlowProvider({"api_key": "k"}).request_payout("0xa", "USDC", "5", "base", "")
    assert err.value.status == 422
    assert str(err.value) == "Amount exceeds your available balance."


# --- CoinGecko ----------------------------------------------------------


def _prices(req):
    return httpx.Response(200, json=[{
        "id": "bitcoin", "name": "Bitcoin", "symbol": "btc", "current_price": 1, "price_change_percentage_24h": 2.0,
        "last_updated": "2023-11-14T22:13:20.000Z", "image": "https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png",
    }])


async def test_one_cache_for_every_org(monkeypatch):
    seen = _serve(monkeypatch, _prices)
    await CoinGeckoProvider({"watchlist": ["bitcoin"]}).get_prices(["bitcoin"])
    await CoinGeckoProvider({}).get_prices(["bitcoin"])  # another org, same coins
    assert len(seen) == 1
    assert seen[0].url.path == "/api/v3/coins/markets"


async def test_prices_carry_logo_and_keep_the_old_shape(monkeypatch):
    _serve(monkeypatch, _prices)
    btc = (await CoinGeckoProvider().get_prices(["bitcoin"]))["bitcoin"]
    assert btc["usd"] == 1 and btc["usd_24h_change"] == 2.0
    assert btc["last_updated_at"] == 1700000000
    assert btc["image"].startswith("https://coin-images.coingecko.com/")


async def test_cache_expires_after_five_minutes(monkeypatch):
    seen = _serve(monkeypatch, _prices)
    await CoinGeckoProvider().get_prices(["bitcoin"])
    key = next(iter(coingecko._cache))
    fetched, value = coingecko._cache[key]
    coingecko._cache[key] = (fetched - coingecko.CACHE_TTL - 1, value)
    await CoinGeckoProvider().get_prices(["bitcoin"])
    assert len(seen) == 2


@pytest.mark.parametrize(
    ("config", "base", "header"),
    [
        ({"api_key": "CG-demo"}, "https://api.coingecko.com/", "x-cg-demo-api-key"),
        ({"api_key": "CG-demo", "plan": "demo"}, "https://api.coingecko.com/", "x-cg-demo-api-key"),
        ({"api_key": "CG-pro", "plan": "pro"}, "https://pro-api.coingecko.com/", "x-cg-pro-api-key"),
    ],
)
async def test_demo_and_pro_keys(monkeypatch, config, base, header):
    seen = _serve(monkeypatch, _prices)
    await CoinGeckoProvider(config).get_prices(["bitcoin"])
    assert str(seen[0].url).startswith(base)
    assert seen[0].headers[header] == config["api_key"]


async def test_no_key_sends_no_key_header(monkeypatch):
    seen = _serve(monkeypatch, _prices)
    await CoinGeckoProvider({"api_key": ""}).get_prices(["bitcoin"])
    assert not any(h.startswith("x-cg-") for h in seen[0].headers)


async def test_rate_limited_serves_last_good_prices(monkeypatch):
    _serve(monkeypatch, _prices)
    first = await CoinGeckoProvider().get_prices(["bitcoin"])
    key = next(iter(coingecko._cache))
    fetched, value = coingecko._cache[key]
    coingecko._cache[key] = (fetched - coingecko.CACHE_TTL - 1, value)
    _serve(monkeypatch, lambda req: httpx.Response(429))
    assert await CoinGeckoProvider().get_prices(["bitcoin"]) == first


@pytest.mark.parametrize("status", [429, 503])
async def test_busy_with_nothing_cached_is_unavailable(monkeypatch, status):
    _serve(monkeypatch, lambda req: httpx.Response(status))
    with pytest.raises(MarketDataUnavailable):
        await CoinGeckoProvider().get_trending()
