import logging
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException
from friday_common import (
    FieldSpec,
    first_delivery,
    get_session,
    require_kernel_token,
    set_org_context,
    Principal,
    ResourceSpec,
    create_app,
    get_current_principal,
    get_integration_config,
    get_org_session,
    publish_event,
    resource,
)
from friday_common.integrations import SlackProvider
from friday_common.access import Scope, people_in, require
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import PRIORITIES, Activity, Opportunity
from .schemas import STAGES, ActivityCreate, ActivityOut, OpportunityCreate, OpportunityOut, OpportunityUpdate

logger = logging.getLogger("friday.crm")

resource(
    ResourceSpec(
        name="opportunity",
        app="crm",
        label="Opportunity",
        label_plural="Opportunities",
        views=("list", "kanban", "form"),
        kanban_group_by="stage",
        search_fields=("contact_name", "company"),
        fields=(
            FieldSpec("contact_name", "Contact", "text", required=True),
            FieldSpec("company", "Company", "text"),
            FieldSpec("contact_email", "Email", "email"),
            FieldSpec("stage", "Stage", "select", options=STAGES, required=True),
            FieldSpec("priority", "Priority", "select", options=PRIORITIES, required=True),
            FieldSpec("value_cents", "Value", "currency", help="What the deal is worth if you win it. The pipeline adds these up per stage."),
            FieldSpec("currency", "Currency", "text"),
            FieldSpec("next_step_at", "Next step", "date", help="When you'll follow up. The deal turns red once this date passes."),
            FieldSpec("notes", "Notes", "textarea", list_visible=False),
            FieldSpec("lost_reason", "Lost reason", "text", list_visible=False),
            FieldSpec("created_at", "Created", "datetime", form_visible=False),
        ),
    )
)

resource(
    ResourceSpec(
        name="activity",
        app="crm",
        label="Activity",
        label_plural="Activities",
        views=("list",),
        search_fields=("body",),
        fields=(
            FieldSpec("opportunity_id", "Opportunity", "reference", reference="crm.opportunity", required=True),
            FieldSpec("body", "Note", "textarea", required=True),
            FieldSpec("created_at", "When", "datetime", form_visible=False),
        ),
    )
)

app = create_app("friday-crm")
router = APIRouter(prefix="/opportunities", tags=["opportunities"])
activities_router = APIRouter(prefix="/activities", tags=["activities"])


async def _notify_slack(org_id: str, text: str) -> None:
    """Best-effort: an org that hasn't connected Slack (the common case)
    just gets no notification, same posture as `publish_event` -- a
    notification failing or being unconfigured must never fail the
    opportunity update that triggered it."""
    try:
        config = await get_integration_config(org_id, "slack")
        if not config.get("webhook_url"):
            return
        await SlackProvider(config).notify(text)
    except Exception as exc:  # noqa: BLE001 -- see docstring, this must never propagate
        logger.warning("slack notify failed: %s", exc)


@router.get("", response_model=list[OpportunityOut])
async def list_opportunities(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("crm.read")),
    session: AsyncSession = Depends(get_org_session),
):
    rows = await session.execute(
        _scoped(select(Opportunity).where(Opportunity.org_id == uuid.UUID(principal.org_id)), await _people(scope, principal)).order_by(
            Opportunity.created_at.desc()
        )
    )
    return rows.scalars().all()


@router.post("", response_model=OpportunityOut, status_code=201)
async def create_opportunity(
    body: OpportunityCreate,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require("crm.write")),
    session: AsyncSession = Depends(get_org_session),
):
    if body.stage not in STAGES:
        raise HTTPException(422, f"stage must be one of {STAGES}")
    if body.priority not in PRIORITIES:
        raise HTTPException(422, f"priority must be one of {PRIORITIES}")
    now = datetime.now(UTC)
    opp = Opportunity(
        org_id=uuid.UUID(principal.org_id),
        created_by=uuid.UUID(principal.user_id),
        created_at=now,
        updated_at=now,
        **body.model_dump(),
    )
    session.add(opp)
    await session.commit()
    await session.refresh(opp)
    return opp


def _activities_in(q, who):
    """Activities on the deals `who` may see."""
    if who is None:
        return q
    return q.where(Activity.opportunity_id.in_(select(Opportunity.id).where(Opportunity.created_by.in_(who))))


def _scoped(q, who):
    return q if who is None else q.where(Opportunity.created_by.in_(who))


async def _people(scope: Scope, principal: Principal):
    """Whose deals `scope` covers (None = everyone's); a deal is its
    creator's."""
    who = await people_in(scope, principal.org_id)
    return None if who is None else [uuid.UUID(x) for x in who if _is_uuid(x)]


def _is_uuid(x: str) -> bool:
    try:
        uuid.UUID(x)
        return True
    except ValueError:
        return False


async def _check_deal(scope: Scope, principal: Principal, opp: Opportunity) -> None:
    who = await _people(scope, principal)
    if who is not None and opp.created_by not in who:
        raise HTTPException(404, "opportunity not found")


async def _get_owned(session: AsyncSession, principal: Principal, opp_id: uuid.UUID) -> Opportunity:
    opp = await session.get(Opportunity, opp_id)
    if opp is None or str(opp.org_id) != principal.org_id:
        raise HTTPException(404, "opportunity not found")
    return opp


@router.get("/{opp_id}", response_model=OpportunityOut)
async def get_opportunity(
    opp_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("crm.read")),
    session: AsyncSession = Depends(get_org_session),
):
    opp = await _get_owned(session, principal, opp_id)
    await _check_deal(scope, principal, opp)
    return opp


@router.patch("/{opp_id}", response_model=OpportunityOut)
async def update_opportunity(
    opp_id: uuid.UUID,
    body: OpportunityUpdate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("crm.write")),
    session: AsyncSession = Depends(get_org_session),
):
    opp = await _get_owned(session, principal, opp_id)
    await _check_deal(scope, principal, opp)
    changes = body.model_dump(exclude_unset=True)
    if "stage" in changes and changes["stage"] not in STAGES:
        raise HTTPException(422, f"stage must be one of {STAGES}")
    if "priority" in changes and changes["priority"] not in PRIORITIES:
        raise HTTPException(422, f"priority must be one of {PRIORITIES}")

    previous_stage = opp.stage
    for field_name, value in changes.items():
        setattr(opp, field_name, value)
    opp.updated_at = datetime.now(UTC)

    # The one cross-app integration point in the MVP: winning an
    # opportunity gives Invoicing enough to draft an invoice. See
    # kernel/internal/gateway/events.go for where this gets routed. Saved
    # with the stage change, in its transaction (plan 19.2).
    won = previous_stage != "won" and opp.stage == "won"
    if won:
        await publish_event(
            "crm.opportunity.won",
            principal.org_id,
            {
                "opportunity_id": str(opp.id),
                "contact_name": opp.contact_name,
                "contact_email": opp.contact_email,
                "company": opp.company,
                "value_cents": opp.value_cents,
                "currency": opp.currency,
            },
            session=session,
        )
    await session.commit()
    await session.refresh(opp)

    if won:
        await _notify_slack(
            principal.org_id,
            f":tada: Won: {opp.contact_name} ({opp.company}) -- {opp.currency} {opp.value_cents / 100:,.2f}",
        )
    elif previous_stage != "lost" and opp.stage == "lost":
        reason = f" -- {opp.lost_reason}" if opp.lost_reason else ""
        await _notify_slack(principal.org_id, f":x: Lost: {opp.contact_name} ({opp.company}){reason}")

    return opp


@router.delete("/{opp_id}", status_code=204)
async def delete_opportunity(
    opp_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("crm.write")),
    session: AsyncSession = Depends(get_org_session),
):
    opp = await _get_owned(session, principal, opp_id)
    await _check_deal(scope, principal, opp)
    await session.delete(opp)
    await session.commit()


@activities_router.get("", response_model=list[ActivityOut])
async def list_activities(
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("crm.read")),
    session: AsyncSession = Depends(get_org_session),
):
    rows = await session.execute(
        _activities_in(
            select(Activity).where(Activity.org_id == uuid.UUID(principal.org_id)), await _people(scope, principal)
        ).order_by(Activity.created_at.desc())
    )
    return rows.scalars().all()


@activities_router.post("", response_model=ActivityOut, status_code=201)
async def create_activity(
    body: ActivityCreate,
    principal: Principal = Depends(get_current_principal),
    scope: Scope = Depends(require("crm.write")),
    session: AsyncSession = Depends(get_org_session),
):
    opp = await session.get(Opportunity, body.opportunity_id)
    if opp is not None:
        await _check_deal(scope, principal, opp)
    if opp is None or str(opp.org_id) != principal.org_id:
        raise HTTPException(404, "opportunity not found")
    activity = Activity(
        org_id=uuid.UUID(principal.org_id),
        opportunity_id=body.opportunity_id,
        body=body.body,
        created_at=datetime.now(UTC),
    )
    session.add(activity)
    await session.commit()
    await session.refresh(activity)
    return activity


hooks = APIRouter(prefix="/internal/webhooks", tags=["webhooks"])


@hooks.post("/viewing-requested", dependencies=[Depends(require_kernel_token)], status_code=204)
async def viewing_requested(body: dict, session: AsyncSession = Depends(get_session)):
    """properties.viewing.requested (apps/properties): someone asked to see
    a unit, so it's a new deal in the pipeline too. Once per event."""
    p = body.get("payload", {})
    await _website_deal(session, body, f"Viewing: {p.get('unit_title', '')}", "Viewing request")


@hooks.post("/hire-requested", dependencies=[Depends(require_kernel_token)], status_code=204)
async def hire_requested(body: dict, session: AsyncSession = Depends(get_session)):
    """fleets.hire.requested: a hire booked on the website is a deal too."""
    p = body.get("payload", {})
    await _website_deal(session, body, f"Hire request {p.get('number', '')}: {p.get('what', '')}", "Hire request")


@hooks.post("/stay-requested", dependencies=[Depends(require_kernel_token)], status_code=204)
async def stay_requested(body: dict, session: AsyncSession = Depends(get_session)):
    """hospitality.stay.requested: a room asked for on the website is a deal too."""
    p = body.get("payload", {})
    first = f"Stay: room {p.get('room_name', '')}, {p.get('check_in', '')} to {p.get('check_out', '')}"
    await _website_deal(session, body, first, "Stay request")


async def _website_deal(session: AsyncSession, body: dict, first_line: str, fallback_name: str) -> None:
    org_id = body["org_id"]
    await set_org_context(session, org_id)
    if not await first_delivery(session, body):
        return
    p = body.get("payload", {})
    now = datetime.now(UTC)
    note = "\n".join(x for x in (first_line, p.get("phone", ""), p.get("note", "")) if x)
    session.add(
        Opportunity(
            org_id=uuid.UUID(org_id),
            contact_name=p.get("name") or fallback_name,
            contact_email=p.get("email", ""),
            notes=note,
            created_at=now,
            updated_at=now,
        )
    )
    await session.commit()


app.include_router(router)
app.include_router(activities_router)
app.include_router(hooks)
