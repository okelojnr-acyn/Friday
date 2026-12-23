"""How automatic eTIMS sending is going, for Friday Cloud Labs support.

After each pass the background senders (OSCU and DigiTax) record one
business's state here, under that business's own database context (row-
level security never lets one query see every business). Invoicing's
/health adds the totals, the kernel's /health passes them on, and Friday
Host alerts support when sales stop reaching KRA. Totals only: /health is
public, so no business names, ids or amounts."""

import time
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .etims_routes import _in_scope
from .models import Invoice

LATE = timedelta(hours=1)  # a sale not with KRA an hour after it was made counts as waiting
STALE = 900  # seconds: a business not seen for 15 minutes (turned off) drops out
NEEDS_PERSON = timedelta(days=365)  # next try further than this = never automatic (994)

_state: dict[str, dict] = {}


async def record(session: AsyncSession, org: uuid.UUID, mode: str, now: datetime | None = None) -> dict:
    """One business's eTIMS sending state, kept for summary()."""
    now = now or datetime.now(UTC)
    made = func.coalesce(Invoice.issued_at, Invoice.created_at)
    open_ = Invoice.etims_status.in_(("unfiled", "pending", "failed"))
    late = and_(open_, made < now - LATE)
    row = (
        await session.execute(
            select(
                func.count().filter(late),
                func.min(made).filter(late),
                func.count().filter(Invoice.etims_status == "failed"),
                func.count().filter(and_(Invoice.etims_status == "failed", Invoice.etims_next_attempt_at > now + NEEDS_PERSON)),
            ).where(Invoice.org_id == org, _in_scope())
        )
    ).one()
    waiting, oldest, failing, person = row
    state = {
        "mode": mode,
        "waiting": int(waiting or 0),
        "oldest_waiting_seconds": int((now - oldest).total_seconds()) if oldest else 0,
        "failing": int(failing or 0),
        "needs_person": int(person or 0),
        "seen": time.monotonic(),
    }
    _state[str(org)] = state
    return state


def summary() -> dict:
    """Totals across the businesses seen in the last 15 minutes."""
    now = time.monotonic()
    for org in [o for o, s in _state.items() if now - s["seen"] > STALE]:
        _state.pop(org, None)
    live = list(_state.values())
    return {
        "etims": {
            "businesses": len(live),
            "businesses_waiting": sum(1 for s in live if s["waiting"]),
            "waiting": sum(s["waiting"] for s in live),
            "oldest_waiting_seconds": max((s["oldest_waiting_seconds"] for s in live), default=0),
            "failing": sum(s["failing"] for s in live),
            "needs_person": sum(s["needs_person"] for s in live),
        }
    }
