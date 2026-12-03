"""Jobs for a till's devices (devices round, step 5, migration 0030).

Guss on Telegram, or someone in Friday, asks a till to print a receipt,
print a note or open its drawer. A Telegram bot can't reach a PC's USB
devices, so the till open on that PC asks for its jobs every few seconds
and does them with its own printer and drawer (web/src/apps/pos/devices.ts).
Opening a drawer from afar is a manager's call, like a refund."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from friday_common import Principal, get_current_principal, get_org_session
from friday_common.access import Scope, require, scope_for
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import TillJob
from .registers import _default_register, _register

router = APIRouter(prefix="/pos", tags=["till-jobs"])

# A job nobody's till picked up within this is dropped: a receipt printed
# an hour later at an empty till helps nobody.
FRESH = timedelta(minutes=10)


class JobIn(BaseModel):
    kind: Literal["print_receipt", "print_text", "open_drawer"]
    number: str = Field("", max_length=40)  # print_receipt: the sale's number
    text: str = Field("", max_length=2000)  # print_text
    register_id: uuid.UUID | None = None


class JobDone(BaseModel):
    ok: bool
    error: str = Field("", max_length=300)


def _job_out(j: TillJob) -> dict:
    return {"id": str(j.id), "kind": j.kind, "payload": j.payload, "created_at": j.created_at.isoformat()}


@router.post("/jobs", status_code=201)
async def ask_till(
    body: JobIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pos.sell")),
    session: AsyncSession = Depends(get_org_session),
):
    if body.kind == "open_drawer" and scope_for(principal, "sales.refund") is None:
        raise HTTPException(403, "only a manager opens the drawer from afar")
    if body.kind == "print_receipt" and not body.number.strip():
        raise HTTPException(422, "which receipt? give its number")
    if body.kind == "print_text" and not body.text.strip():
        raise HTTPException(422, "nothing to print")
    reg = await _register(session, principal, body.register_id) if body.register_id else await _default_register(session, principal)
    job = TillJob(
        id=uuid.uuid4(),
        org_id=reg.org_id,
        register_id=reg.id,
        kind=body.kind,
        payload={"number": body.number.strip()} if body.kind == "print_receipt" else {"text": body.text} if body.kind == "print_text" else {},
        created_by=principal.email or principal.user_id,
        created_at=datetime.now(UTC),
    )
    session.add(job)
    await session.commit()
    return {"id": str(job.id), "register": reg.name}


@router.get("/registers/{register_id}/jobs")
async def jobs_for_till(
    register_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pos.sell")),
    session: AsyncSession = Depends(get_org_session),
):
    """What this till should do now (the till asks every few seconds)."""
    reg = await _register(session, principal, register_id)
    rows = await session.execute(
        select(TillJob)
        .where(
            TillJob.org_id == reg.org_id,
            TillJob.register_id == reg.id,
            TillJob.status == "new",
            TillJob.created_at > datetime.now(UTC) - FRESH,
        )
        .order_by(TillJob.created_at)
        .limit(20)
    )
    return [_job_out(j) for j in rows.scalars().all()]


@router.post("/jobs/{job_id}/done", status_code=204)
async def job_done(
    job_id: uuid.UUID,
    body: JobDone,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("pos.sell")),
    session: AsyncSession = Depends(get_org_session),
):
    job = await session.get(TillJob, job_id, with_for_update=True)
    if job is None or str(job.org_id) != principal.org_id:
        raise HTTPException(404, "job not found")
    if job.status == "new":  # a second till's answer doesn't overwrite the first
        job.status = "done" if body.ok else "failed"
        job.error = body.error
        job.done_at = datetime.now(UTC)
        await session.commit()
