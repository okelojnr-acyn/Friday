import uuid

import segno
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException
from friday_common import (
    FieldSpec,
    Principal,
    ResourceSpec,
    create_app,
    get_current_principal,
    get_integration_config,
    get_org_session,
    publish_event,
    resource,
)
from friday_common.integrations import AcynWalletProvider, CoinGeckoProvider, FlowError, FlowProvider, MarketDataUnavailable
from friday_common.access import Scope, require, whole_business
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import Transaction, Wallet
from .schemas import BookDeposit, BulkPayoutRequest, CreditTransferSubmit, PaymentRequestIn, PayoutRequest, TransactionOut, WalletOut

resource(
    ResourceSpec(
        name="wallet",
        app="web3",
        label="Wallet",
        label_plural="Wallets",
        views=("list",),
        search_fields=("network", "currency"),
        fields=(
            FieldSpec("network", "Network", "text", required=True),
            FieldSpec("currency", "Currency", "text"),
            FieldSpec("address", "Address", "text"),
            FieldSpec("balance", "Balance", "text"),
            FieldSpec("updated_at", "Last synced", "datetime"),
        ),
    )
)

resource(
    ResourceSpec(
        name="transaction",
        app="web3",
        label="Transaction",
        label_plural="Transactions",
        views=("list",),
        search_fields=("external_id", "to_address"),
        fields=(
            FieldSpec("kind", "Kind", "select", options=("payout", "credit_transfer", "deposit"), required=True),
            FieldSpec("status", "Status", "text"),
            FieldSpec("amount", "Amount", "text"),
            FieldSpec("currency", "Currency", "text"),
            FieldSpec("network", "Network", "text"),
            FieldSpec("to_address", "To", "text", list_visible=False),
            FieldSpec("reason", "Reason", "text", list_visible=False),
            FieldSpec("created_at", "Created", "datetime", form_visible=False),
        ),
    )
)

app = create_app("friday-web3")

wallets_router = APIRouter(prefix="/wallets", tags=["wallets"])
transactions_router = APIRouter(prefix="/transactions", tags=["transactions"])
market_router = APIRouter(prefix="/market", tags=["market"])


def _org(principal: Principal) -> uuid.UUID:
    return uuid.UUID(principal.org_id)


async def _provider(principal: Principal) -> FlowProvider | AcynWalletProvider:
    """Flow when the business connected it; the legacy Acyn Wallet only
    when that is the one connected. Neither is a clean 400, not a
    KeyError out of the provider."""
    config = await get_integration_config(principal.org_id, "flow")
    if config.get("api_key"):
        return FlowProvider(config)
    config = await get_integration_config(principal.org_id, "acyn_wallet")
    if config.get("api_key"):
        return AcynWalletProvider(config)
    raise HTTPException(400, "Flow is not connected: add its API key in Apps & integrations")


@wallets_router.get("/provider")
async def wallet_provider(principal: Principal = Depends(get_current_principal)):
    """Which wallet the Treasury uses. Also how the web tells this app
    knows Flow (an older one answers 404: press Update in Friday Host)."""
    try:
        return {"provider": getattr(await _provider(principal), "key", "acyn_wallet")}
    except HTTPException:
        return {"provider": None}


@wallets_router.get("/networks")
async def wallet_networks(
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("books.read")),
):
    """The networks and currencies the wallet supports, for the Send and
    Receive pickers (Flow's own list: Ethereum shows as "mainnet")."""
    info = await (await _provider(principal)).get_wallet_info()
    return [
        {
            "network": n["network"],
            "display_name": n.get("displayName") or n["network"],
            "currencies": n.get("supportedCurrencies", []),
        }
        for n in info.get("networks", [])
    ]


@wallets_router.get("", response_model=list[WalletOut])
async def list_wallets(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("books.read")),
    session: AsyncSession = Depends(get_org_session),
):
    whole_business(scope)
    rows = await session.execute(
        select(Wallet).where(Wallet.org_id == _org(principal)).order_by(Wallet.network, Wallet.currency)
    )
    return rows.scalars().all()


@wallets_router.post("/refresh", response_model=list[WalletOut])
async def refresh_wallets(
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pay.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """Pulls the treasury's registered networks and per-network balances
    from the wallet (Flow, or legacy Acyn Wallet) and upserts the cached `Wallet` rows -- the
    "Refresh" button on the Treasury panel, not a background poll (see
    ARCHITECTURE.md's "no message broker" posture)."""
    provider = await _provider(principal)
    info = await provider.get_wallet_info()
    address = info.get("address", "")
    now = datetime.now(UTC)

    for net in info.get("networks", []):
        network = net["network"]
        balances = (await provider.get_balance(network=network)).get("balances", [])
        for b in balances:
            existing = await session.execute(
                select(Wallet).where(
                    Wallet.org_id == _org(principal),
                    Wallet.network == network,
                    Wallet.currency == b["currency"],
                )
            )
            wallet = existing.scalar_one_or_none()
            if wallet is None:
                wallet = Wallet(org_id=_org(principal), network=network, currency=b["currency"])
                session.add(wallet)
            wallet.provider = getattr(provider, "key", "acyn_wallet")
            wallet.address = b.get("address") or address
            wallet.balance = str(b["balance"])
            wallet.updated_at = now

    await session.commit()
    rows = await session.execute(select(Wallet).where(Wallet.org_id == _org(principal)).order_by(Wallet.network))
    return rows.scalars().all()


@transactions_router.get("", response_model=list[TransactionOut])
async def list_transactions(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("books.read")),
    session: AsyncSession = Depends(get_org_session),
):
    whole_business(scope)
    rows = await session.execute(
        select(Transaction).where(Transaction.org_id == _org(principal)).order_by(Transaction.created_at.desc())
    )
    return rows.scalars().all()


@transactions_router.post("/payout", response_model=TransactionOut, status_code=201)
async def request_payout(
    body: PayoutRequest,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pay.write")),
    session: AsyncSession = Depends(get_org_session),
):
    # Flow wants a reason on every payout; a blank one gets a default in _payout.
    provider = await _provider(principal)
    rate = await _kes_rate(provider, body.currency)
    return await _payout(session, principal, provider, body.to_address, body.currency, body.amount, body.network, body.reason, rate, body.category)


async def _kes_rate(provider, currency: str) -> float | None:
    """KES per coin from Flow (its /prices), for the books; None if unknown."""
    if getattr(provider, "key", "") != "flow":
        return None
    try:
        prices = await provider.get_prices(currency)
    except FlowError:
        return None
    row = next((p for p in prices.get("prices", []) if p.get("symbol") == currency.upper()), None)
    return row.get("kes") if row else None


async def _payout(
    session: AsyncSession, principal: Principal, provider, to_address: str, currency: str, amount: str, network: str, reason: str,
    kes_rate: float | None = None,
    category: str = "expense",
) -> Transaction:
    """One payout through the wallet, recorded as a pending Transaction and
    sent to the books (web3.payout.sent: Dr 6900, Cr 1050 at kes_rate) in the
    same transaction."""
    reason = reason.strip() or "Payout from Friday"
    result = await provider.request_payout(to_address=to_address.strip(), currency=currency, amount=amount, network=network, reason=reason)
    now = datetime.now(UTC)
    txn = Transaction(
        org_id=_org(principal),
        kind="payout",
        external_id=result["id"],
        status=result.get("status", "pending"),
        amount=result.get("amount", amount),
        currency=result.get("currency", currency),
        network=result.get("network", network),
        to_address=result.get("toAddress", to_address.strip()),
        reason=result.get("reason", reason),
        created_at=now,
        updated_at=now,
    )
    session.add(txn)
    await session.flush()
    if kes_rate:
        await publish_event(
            "web3.payout.sent",
            principal.org_id,
            {
                "payout_id": str(txn.id),
                "amount": txn.amount,
                "currency": txn.currency,
                "kes_cents": round(float(txn.amount) * kes_rate * 100),
                "reason": txn.reason,
                "category": category,
            },
            session=session,
        )
    await session.commit()
    await session.refresh(txn)
    return txn


@transactions_router.post("/payouts/bulk")
async def bulk_payouts(
    body: BulkPayoutRequest,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pay.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """Pay many at once: each row is its own payout, one after another, so
    one refused row (over a limit, a bad address) never stops the rest.
    Returns each row's outcome in order."""
    provider = await _provider(principal)
    rate = await _kes_rate(provider, body.currency)  # once for the whole batch
    out = []
    for i, row in enumerate(body.rows):
        try:
            txn = await _payout(session, principal, provider, row.to_address, body.currency, row.amount, body.network, row.reason, rate, body.category)
            out.append({"row": i, "ok": True, "transaction": TransactionOut.model_validate(txn).model_dump(mode="json")})
        except FlowError as exc:
            await session.rollback()
            out.append({"row": i, "ok": False, "error": str(exc)})
    return {"results": out, "sent": sum(1 for r in out if r["ok"]), "failed": sum(1 for r in out if not r["ok"])}


def _qr(value: str) -> str:
    return segno.make(value, error="m").svg_inline(scale=4, border=2)


@wallets_router.get("/rates")
async def wallet_rates(principal: Principal = Depends(get_current_principal)):
    """USD and KES per coin from Flow (KES derived from CoinGecko's exchange
    rates, as Flow labels it), for the Treasury's values. Empty without Flow."""
    provider = await _provider(principal)
    if getattr(provider, "key", "") != "flow":
        return {"rates": {}, "usdKes": None}
    try:
        prices = await provider.get_prices("USDC,USDT,EURC,PYUSD,ETH,POL")
    except FlowError:
        return {"rates": {}, "usdKes": None}
    return {"rates": {p["symbol"]: {"usd": p.get("usd"), "kes": p.get("kes")} for p in prices.get("prices", [])}, "usdKes": prices.get("usdKes")}


async def _unsorted(session: AsyncSession, principal: Principal, provider, networks: list[str]) -> list[dict]:
    """Deposits Flow recorded that no sale or invoice paid for (no
    paymentRequestId) and that the business hasn't booked yet."""
    booked = set(
        (
            await session.execute(
                select(Transaction.external_id).where(Transaction.org_id == _org(principal), Transaction.kind == "deposit")
            )
        ).scalars()
    )
    out = []
    for network in networks:
        for d in await provider.get_history(network):
            if d.get("paymentRequestId") or not d.get("txId") or d["txId"] in booked:
                continue
            out.append({"tx_id": d["txId"], "network": network, "amount": str(d.get("amount", "0")), "currency": d.get("currency", ""),
                        "created_at": d.get("createdAt"), "tx_hash": d.get("txHash", "")})
    return sorted(out, key=lambda d: d["created_at"] or "", reverse=True)[:50]


@wallets_router.get("/incoming")
async def incoming(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("books.read")),
    session: AsyncSession = Depends(get_org_session),
):
    """Money that arrived on its own (not a till sale or an invoice), to be
    booked: what Flow recorded, minus what paid a payment request, minus
    what's already booked. Flow only; one history call per network you
    hold coins on."""
    whole_business(scope)
    provider = await _provider(principal)
    if getattr(provider, "key", "") != "flow":
        return []
    networks = sorted(
        set((await session.execute(select(Wallet.network).where(Wallet.org_id == _org(principal)))).scalars())
    )
    return await _unsorted(session, principal, provider, networks)


@wallets_router.post("/incoming/book", response_model=TransactionOut, status_code=201)
async def book_deposit(
    body: BookDeposit,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pay.write")),
    session: AsyncSession = Depends(get_org_session),
):
    """Books one deposit as what the business says it was (a sale, a debt
    paid, owner money, a donation): Dr 1050 USDC wallet, Cr that account,
    at the KES value now. The amount is read from Flow again, never taken
    from the request. Once per deposit."""
    provider = await _provider(principal)
    if getattr(provider, "key", "") != "flow":
        raise HTTPException(400, "booking deposits needs Flow")
    found = next((d for d in await _unsorted(session, principal, provider, [body.network]) if d["tx_id"] == body.tx_id), None)
    if found is None:
        raise HTTPException(404, "no such deposit to book (already booked, or it paid a sale or invoice)")
    rate = await _kes_rate(provider, found["currency"])
    now = datetime.now(UTC)
    labels = {"sale": "Sale", "debt": "Customer paid a debt", "owner": "Owner put money in", "donation": "Donation"}
    txn = Transaction(
        org_id=_org(principal), kind="deposit", external_id=found["tx_id"], status="booked", amount=found["amount"],
        currency=found["currency"], network=body.network, to_address="", reason=labels[body.category], created_at=now, updated_at=now,
    )
    session.add(txn)
    await session.flush()
    if rate:
        await publish_event(
            "web3.deposit.booked",
            principal.org_id,
            {"deposit_id": str(txn.id), "tx_id": found["tx_id"], "amount": found["amount"], "currency": found["currency"],
             "kes_cents": round(float(found["amount"]) * rate * 100), "category": body.category},
            session=session,
        )
    await session.commit()
    await session.refresh(txn)
    return txn


@wallets_router.get("/receive")
async def receive_address(
    network: str,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("books.read")),
    session: AsyncSession = Depends(get_org_session),
):
    """The wallet's address on `network`, with a QR of it (from the cached
    balances; Refresh fills them)."""
    whole_business(scope)
    row = (
        await session.execute(
            select(Wallet).where(Wallet.org_id == _org(principal), Wallet.network == network, Wallet.address != "").limit(1)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(404, "no address for this network yet: press Refresh balances")
    return {"network": network, "address": row.address, "qr_svg": _qr(row.address)}


@wallets_router.post("/requests", status_code=201)
async def request_payment(
    body: PaymentRequestIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pay.write")),
):
    """Ask someone for an exact amount: Flow adds a tiny unique tag so the
    payment is recognised, and gives a wallet link shown as a QR. Flow only."""
    provider = await _provider(principal)
    if getattr(provider, "key", "") != "flow":
        raise HTTPException(400, "payment requests need Flow")
    pr = await provider.create_payment_request(
        network=body.network,
        currency=body.currency.upper(),
        amount=body.amount,
        reference=f"web3:{uuid.uuid4()}",
        description=body.description,
        expires_in_minutes=24 * 60,
    )
    return {**pr, "qr_svg": _qr(pr.get("paymentUri") or pr["address"])}


@wallets_router.get("/requests/{request_id}")
async def payment_request_status(request_id: str, principal: Principal = Depends(get_current_principal)):
    provider = await _provider(principal)
    if getattr(provider, "key", "") != "flow":
        raise HTTPException(400, "payment requests need Flow")
    return await provider.get_payment_request(request_id)


@transactions_router.post("/credit-transfer", response_model=TransactionOut, status_code=201)
async def submit_credit_transfer(
    body: CreditTransferSubmit,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pay.write")),
    session: AsyncSession = Depends(get_org_session),
):
    provider = await _provider(principal)
    result = await provider.submit_credit_transfer(body.message)
    now = datetime.now(UTC)
    txn = Transaction(
        org_id=_org(principal),
        kind="credit_transfer",
        external_id=result["id"],
        status=result.get("status", "PDNG"),
        amount=result.get("amount", ""),
        currency=result.get("currency", ""),
        reason=result.get("decisionReason") or "",
        created_at=now,
        updated_at=now,
    )
    session.add(txn)
    await session.commit()
    await session.refresh(txn)
    return txn


async def _get_owned_transaction(session: AsyncSession, principal: Principal, txn_id: uuid.UUID) -> Transaction:
    txn = await session.get(Transaction, txn_id)
    if txn is None or str(txn.org_id) != principal.org_id:
        raise HTTPException(404, "transaction not found")
    return txn


@transactions_router.post("/{txn_id}/refresh-status", response_model=TransactionOut)
async def refresh_transaction_status(
    txn_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pay.write")),
    session: AsyncSession = Depends(get_org_session),
):
    txn = await _get_owned_transaction(session, principal, txn_id)
    provider = await _provider(principal)
    result = (
        await provider.get_payout_status(txn.external_id)
        if txn.kind == "payout"
        else await provider.get_credit_transfer_status(txn.external_id)
    )
    before = txn.status
    txn.status = result.get("status", txn.status)
    txn.updated_at = datetime.now(UTC)
    if txn.kind == "payout" and txn.status in ("rejected", "failed") and before not in ("rejected", "failed"):
        # Refused after all: the books reverse what web3.payout.sent booked.
        await publish_event("web3.payout.failed", principal.org_id, {"payout_id": str(txn.id), "reason": txn.reason}, session=session)
    await session.commit()
    await session.refresh(txn)
    return txn


@market_router.get("/prices")
async def market_prices(
    ids: str | None = None,
    principal: Principal = Depends(get_current_principal),
):
    """The Market mini-app's prices, from CoinGecko through one cache
    every business shares (5 minutes, see coingecko.py), so a page view
    costs almost no CoinGecko calls. `ids` is a comma-separated list of
    CoinGecko coin ids; else the org's saved watchlist, else a default.
    Each coin carries `last_updated_at` (unix seconds): when CoinGecko is
    busy the last good prices come back and the page says how old."""
    config = await get_integration_config(principal.org_id, "coingecko")
    provider = CoinGeckoProvider(config)
    coin_ids = ids.split(",") if ids else provider.watchlist
    try:
        return await provider.get_prices(coin_ids)
    except MarketDataUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc


@market_router.get("/trending")
async def market_trending(principal: Principal = Depends(get_current_principal)):
    config = await get_integration_config(principal.org_id, "coingecko")
    try:
        return await CoinGeckoProvider(config).get_trending()
    except MarketDataUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc


app.include_router(wallets_router)
app.include_router(transactions_router)
app.include_router(market_router)
