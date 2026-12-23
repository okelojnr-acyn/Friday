"""eTIMS sending totals for Friday Cloud Labs support: what each sender
pass records, the totals /health shows (counts only), and that a business
no longer seen drops out."""

import time
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from friday_common import set_org_context
from friday_common.db import get_session

from app import etims_health
from tests.test_etims_routes import sale


async def _record(org, now):
    async for session in get_session():
        await set_org_context(session, str(org))
        return await etims_health.record(session, org, "oscu", now=now)


async def test_totals_for_support_count_only_late_sales(client, as_principal, principal, monkeypatch):
    as_principal(replace(principal, role="admin"))
    etims_health._state.clear()
    await client.post("/pos/sales", json=sale("P051234567X"))
    await client.post("/pos/sales", json=sale())

    # Just made: nothing is late yet.
    state = await _record(principal.org_id, datetime.now(UTC))
    assert state["waiting"] == 0 and state["oldest_waiting_seconds"] == 0

    # Two hours on, both are still not with KRA.
    state = await _record(principal.org_id, datetime.now(UTC) + timedelta(hours=2))
    assert state["waiting"] == 2 and state["oldest_waiting_seconds"] >= 7000
    totals = etims_health.summary()["etims"]
    assert totals == {"businesses": 1, "businesses_waiting": 1, "waiting": 2,
                      "oldest_waiting_seconds": state["oldest_waiting_seconds"], "failing": 0, "needs_person": 0}

    # /health carries the totals, and nothing that names a business.
    body = (await client.get("/health")).json()
    assert body["status"] == "ok" and body["etims"]["waiting"] == 2
    assert str(principal.org_id) not in str(body)

    # A business not seen for 15 minutes (turned off) drops out.
    etims_health._state[str(principal.org_id)]["seen"] = time.monotonic() - etims_health.STALE - 1
    assert etims_health.summary()["etims"]["businesses"] == 0
