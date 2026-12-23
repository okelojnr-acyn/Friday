"""What KRA's eTIMS lists for a business that sends straight to KRA
(OSCU/VSCU): code lists, item classes and branches, refreshed once a day,
and KRA's notices. The background sender (etims_oscu) syncs them for each
business before sending, so they arrive within a minute of the device
being initialised. Inventory's product form searches the item classes;
the eTIMS filing page shows the notices."""

import json
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Query
from friday_common import Principal, get_current_principal, get_org_session
from friday_common.auth import require_role
from friday_common.etims import OscuClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

SYNC_EVERY = timedelta(hours=24)
FIRST = "20180101000000"  # "everything" for KRA's lastReqDt
LISTS = ("codes", "item_classes", "branches")

router = APIRouter(prefix="/etims", tags=["etims"])


async def _last_synced(session: AsyncSession, org: uuid.UUID) -> datetime | None:
    """The oldest list's sync time; None when any list is missing."""
    rows = (
        await session.execute(text("SELECT kind, synced_at FROM etims_kra_lists WHERE org_id = :org"), {"org": org})
    ).all()
    have = {r.kind: r.synced_at for r in rows}
    if any(k not in have for k in LISTS):
        return None
    return min(have.values())


async def sync_kra_lists(session: AsyncSession, org: uuid.UUID, client: OscuClient, now: datetime | None = None) -> dict:
    """Refreshes the lists when a day has passed (or one is missing) and
    fetches KRA's notices then too. Raises EtimsError if KRA refuses; the
    caller logs it and goes on sending sales."""
    now = now or datetime.now(UTC)
    last = await _last_synced(session, org)
    if last is not None and now - last < SYNC_EVERY:
        return {}
    got = {"codes": await client.codes(FIRST), "item_classes": await client.item_classes(FIRST), "branches": await client.branches(FIRST)}
    for kind, data in got.items():
        await session.execute(
            text(
                """
                INSERT INTO etims_kra_lists (org_id, kind, data, synced_at) VALUES (:org, :kind, CAST(:data AS jsonb), :now)
                ON CONFLICT (org_id, kind) DO UPDATE SET data = EXCLUDED.data, synced_at = EXCLUDED.synced_at
                """
            ),
            {"org": org, "kind": kind, "data": json.dumps(data), "now": now},
        )
    since = (
        await session.execute(text("SELECT max(registered_at) FROM etims_notices WHERE org_id = :org"), {"org": org})
    ).scalar() or FIRST
    notices = await client.notices(since)
    for n in notices:
        try:
            number = int(n.get("noticeNo"))
        except (TypeError, ValueError):
            continue
        await session.execute(
            text(
                """
                INSERT INTO etims_notices (org_id, notice_no, title, content, detail_url, registered_by, registered_at)
                VALUES (:org, :no, :title, :content, :url, :by, :at)
                ON CONFLICT (org_id, notice_no) DO NOTHING
                """
            ),
            {
                "org": org,
                "no": number,
                "title": str(n.get("title") or "")[:500],
                "content": str(n.get("cont") or "")[:20000],
                "url": str(n.get("dtlUrl") or "")[:1000],
                "by": str(n.get("regrNm") or "")[:200],
                "at": str(n.get("regDt") or "")[:14],
            },
        )
    await session.commit()
    return {kind: len(data) for kind, data in got.items()} | {"notices": len(notices)}


@router.get("/item-classes")
async def item_classes(
    q: str = Query(default="", max_length=60),
    limit: int = Query(default=20, ge=1, le=50),
    _: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_org_session),
):
    """KRA's item classes in use, matched by code prefix or by name; the
    most specific (the 10-digit codes products need) first. `available` is
    false until KRA's list has been downloaded (OSCU/VSCU only)."""
    available = (
        await session.execute(text("SELECT 1 FROM etims_kra_lists WHERE kind = 'item_classes'"))
    ).first() is not None
    q = q.strip()
    if not available or len(q) < 2:
        return {"available": available, "items": []}
    by_code = q.isdigit()
    rows = (
        await session.execute(
            text(
                """
                SELECT e->>'itemClsCd' AS code, e->>'itemClsNm' AS name,
                       COALESCE((e->>'itemClsLvl')::int, 0) AS level, e->>'taxTyCd' AS tax_type
                FROM etims_kra_lists l, jsonb_array_elements(l.data) e
                WHERE l.kind = 'item_classes' AND COALESCE(e->>'useYn', 'Y') = 'Y'
                  AND (CASE WHEN :by_code THEN e->>'itemClsCd' LIKE :prefix ELSE e->>'itemClsNm' ILIKE :like END)
                ORDER BY level DESC, code
                LIMIT :limit
                """
            ),
            {"by_code": by_code, "prefix": q + "%", "like": "%" + q.replace("%", "").replace("_", "") + "%", "limit": limit},
        )
    ).mappings().all()
    return {"available": True, "items": [dict(r) for r in rows]}


@router.get("/notices")
async def notices(
    _: Principal = Depends(require_role("admin")),
    session: AsyncSession = Depends(get_org_session),
):
    """KRA's notices to this business, newest first."""
    rows = (
        await session.execute(
            text(
                """
                SELECT notice_no, title, content, detail_url, registered_by, registered_at, received_at
                FROM etims_notices ORDER BY registered_at DESC, notice_no DESC LIMIT 50
                """
            )
        )
    ).mappings().all()
    return [dict(r) for r in rows]
