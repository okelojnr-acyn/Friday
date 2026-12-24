"""What to buy, and how much: reorder by how fast each product sells and
how long its supplier takes (plan: system/dev/PLAN-2026-12-23 §4).

One rule for every trade: a shop's products and a restaurant's
ingredients both leave stock as till sales (recipes arrive through the
same pos-sale webhook), so ingredient usage needs no special case.
Pure functions here; main.py reads the ledger and calls them."""

import math
from dataclasses import dataclass
from decimal import Decimal

WINDOW_DAYS = 28  # how far back sales count
RECENT_DAYS = 7  # the last week counts double, so a trend shows sooner
DEFAULT_LEAD_DAYS = 2  # no received purchase orders yet
REVIEW_DAYS = 7  # the usual order cycle: weekly
FRESH_DAYS = 7  # keeps this long or less: fresh, ordered daily
SOON_DAYS = 3  # "buy soon": will reach the reorder level within this many days


@dataclass
class Suggestion:
    daily: Decimal  # base units sold per day (weighted)
    lead_days: Decimal
    reorder_at: Decimal  # base units
    order_qty: Decimal  # base units to buy now to cover lead + review
    order_units: int  # the same, in purchase units (rounded up)
    days_left: Decimal | None  # None when it isn't selling
    flag: str  # "now", "soon" or ""


def daily_rate(sold_per_day: list[Decimal]) -> Decimal:
    """Weighted mean of units sold per day, oldest first; the last
    RECENT_DAYS days weigh double. Days with no sales are zeros."""
    if not sold_per_day:
        return Decimal(0)
    n = len(sold_per_day)
    weights = [2 if i >= n - RECENT_DAYS else 1 for i in range(n)]
    return sum((Decimal(q) * w for q, w in zip(sold_per_day, weights)), Decimal(0)) / sum(weights)


def lead_time(days: list[Decimal], usual: int | None = None) -> Decimal:
    """Median days from ordering to receiving over the given purchase
    orders (newest few); at least one day. With no orders yet: the
    product's usual days (`usual`), else DEFAULT_LEAD_DAYS."""
    if not days:
        return max(Decimal(usual), Decimal(1)) if usual is not None else Decimal(DEFAULT_LEAD_DAYS)
    s = sorted(Decimal(d) for d in days)
    mid = len(s) // 2
    median = s[mid] if len(s) % 2 else (s[mid - 1] + s[mid]) / 2
    return max(median, Decimal(1))


def suggest(
    on_hand: Decimal,
    reorder_point: Decimal,
    purchase_factor: Decimal,
    sold_per_day: list[Decimal],
    lead_days: Decimal,
    shelf_life_days: int | None = None,
) -> Suggestion:
    """The owner's reorder point wins when set; otherwise it comes from
    the sales rate. With no sales yet it falls back to the old rule
    (flag at the reorder point, top up to twice it). Fresh goods (keep
    FRESH_DAYS or less) are ordered daily and never beyond what sells
    before they spoil."""
    on_hand, reorder_point = Decimal(on_hand), Decimal(reorder_point)
    factor = Decimal(purchase_factor) if Decimal(purchase_factor) > 0 else Decimal(1)
    daily = daily_rate(sold_per_day)
    if daily <= 0:
        flag = "now" if reorder_point > 0 and on_hand <= reorder_point else ""
        order = max(reorder_point * 2 - on_hand, Decimal(0)) if flag else Decimal(0)
        return Suggestion(daily, lead_days, reorder_point, order, _units(order, factor, flag), None, flag)
    # shortcut: a flat buffer of half the lead-time demand, not a z-score; upgrade once 90+ days of moves are kept.
    safety = daily * lead_days / 2
    reorder_at = reorder_point if reorder_point > 0 else Decimal(math.ceil(daily * lead_days + safety))
    fresh = shelf_life_days is not None and shelf_life_days <= FRESH_DAYS
    order = max(daily * (lead_days + (1 if fresh else REVIEW_DAYS)) + safety - on_hand, Decimal(0))
    if shelf_life_days is not None:
        order = min(order, max(daily * shelf_life_days - on_hand, Decimal(0)))
    days_left = on_hand / daily
    if on_hand <= reorder_at:
        flag = "now"
    elif on_hand <= reorder_at + daily * SOON_DAYS:
        flag = "soon"
    else:
        flag = ""
    return Suggestion(daily, lead_days, reorder_at, order, _units(order, factor, flag), days_left, flag)


def plan_qty(on_hand: Decimal, daily: Decimal, lead_days: Decimal, days: int) -> Decimal:
    """Base units to buy over the next `days` days: the restock rule over a
    horizon (sales over days + lead, plus the same safety, less on hand).
    Nothing for a product that isn't selling."""
    if daily <= 0:
        return Decimal(0)
    return max(daily * (days + lead_days) + daily * lead_days / 2 - Decimal(on_hand), Decimal(0))


OVERSTOCK_DAYS = 45  # more stock than this many days' sales: don't reorder


def overstock(on_hand: Decimal, daily: Decimal, shelf_life_days: int | None = None) -> str:
    """Why not to buy more of a product with stock on hand: "not_selling"
    (nothing sold in WINDOW_DAYS), "spoils" (won't sell before its shelf
    life), "too_much" (over OVERSTOCK_DAYS of sales); "" when it's fine."""
    on_hand = Decimal(on_hand)
    if on_hand <= 0:
        return ""
    if daily <= 0:
        return "not_selling"
    days = on_hand / daily
    if shelf_life_days is not None and days > shelf_life_days:
        return "spoils"
    return "too_much" if days > OVERSTOCK_DAYS else ""


def _units(order: Decimal, factor: Decimal, flag: str) -> int:
    """Purchase units to cover order; at least one when it's flagged."""
    units = math.ceil(order / factor) if order > 0 else 0
    return max(units, 1) if flag else units
