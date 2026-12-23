"""Sends sales straight to KRA (OSCU or VSCU) in the background, like
etims_digitax.run_digitax does for DigiTax. Started with the app only when
ETIMS_AUTOMATION=1; the kernel lists only businesses that turned automatic
sending on and have a device key. Each pass also keeps KRA's code lists,
item classes, branches and notices current (etims_kra_lists). The sending itself (claim, numbering,
retries, duplicates) is etims_routes.send_unfiled, the same code the
"Send now" button runs."""

import asyncio
import logging
import uuid

import httpx
from friday_common import set_org_context
from friday_common.db import get_session
from friday_common.etims import EtimsConfig, EtimsError, OscuClient
from friday_common.etims.kernel import get_etims_config
from friday_common.settings import get_settings

from . import etims_health
from .etims_kra_lists import sync_kra_lists
from .etims_routes import send_unfiled

log = logging.getLogger("friday.invoicing.etims")


def oscu_on(cfg: dict) -> bool:
    """This business sends straight to KRA and the server allows it (the
    kernel's `enabled` already includes ETIMS_AUTOMATION)."""
    return cfg.get("mode") in ("oscu", "vscu") and bool(cfg.get("enabled")) and bool(cfg.get("cmc_key"))


async def _oscu_orgs() -> list[str]:
    s = get_settings()
    async with httpx.AsyncClient(timeout=5.0) as http:
        resp = await http.get(f"{s.kernel_internal_url}/etims-oscu", headers={"Authorization": f"Bearer {s.kernel_events_token}"})
    if resp.status_code == 404:
        return []  # a kernel from before the scheduled sender
    resp.raise_for_status()
    return [str(o) for o in resp.json().get("org_ids") or []]


async def sweep_once() -> dict[str, dict]:
    """One pass over every OSCU/VSCU business; what each sent."""
    out: dict[str, dict] = {}
    for org in await _oscu_orgs():
        cfg = await get_etims_config(org)
        if not oscu_on(cfg):
            continue
        async for session in get_session():
            await set_org_context(session, org)
            client = OscuClient(EtimsConfig.from_kernel(cfg))
            # KRA's lists once a day (and right after the device is set up);
            # a refusal here never holds up the sales.
            try:
                lists = await sync_kra_lists(session, uuid.UUID(org), client)
                if lists:
                    log.info("eTIMS lists from KRA for %s: %s", org, lists)
            except EtimsError as exc:
                await session.rollback()
                log.warning("eTIMS lists for %s: %s", org, exc)
            res = await send_unfiled(session, uuid.UUID(org), cfg, client)
            await etims_health.record(session, uuid.UUID(org), cfg.get("mode") or "oscu")
            if any(res.values()):
                out[org] = res
    return out


async def run_oscu(interval_seconds: float = 30.0) -> None:
    """Background loop: never stops on one business's or one pass's error."""
    while True:
        try:
            for org, res in (await sweep_once()).items():
                log.info("eTIMS straight to KRA for %s: %s", org, res)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 -- keep the loop alive
            log.warning("OSCU loop: %s", exc)
        await asyncio.sleep(interval_seconds)
