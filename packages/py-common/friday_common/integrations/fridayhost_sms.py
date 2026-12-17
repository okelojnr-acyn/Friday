"""SMS on Friday Host's own account (Friday Host's internal/messaging), for
a business without an SMS account of its own: KES 1 per SMS part, paid
from its Friday Host credits. Friday Host saves the config itself when the
owner turns it on in Billing ("Texts from Friday"): `api_key` (a key that
can only send SMS) and `base_url`. Used after the business's own Talk Sasa
or Africa's Talking (sms.py)."""

import httpx

from .base import SmsProvider

DEFAULT_BASE = "https://api.fridayhost.dev"


class FridayHostSmsProvider(SmsProvider):
    def __init__(self, config: dict, transport: httpx.AsyncBaseTransport | None = None):
        self.key = config["api_key"]
        self.base = str(config.get("base_url") or DEFAULT_BASE).rstrip("/")
        self._transport = transport

    async def send(self, to: str, message: str) -> dict:
        # No retry: Friday Host charges only for texts that went out, but a
        # timed-out request may still have sent one.
        async with httpx.AsyncClient(timeout=15.0, transport=self._transport) as client:
            resp = await client.post(
                f"{self.base}/messaging/sms",
                headers={
                    "Authorization": f"Bearer {self.key}",
                    "Accept": "application/json",
                },
                json={"to": to, "message": message},
            )
        if resp.status_code == 402:
            raise RuntimeError(
                "Friday Host credits ran out: top up in Friday Host > Billing"
            )
        if resp.status_code >= 300:
            try:
                reason = resp.json().get("error")
            except ValueError:
                reason = None
            raise RuntimeError(
                f"Friday Host didn't send it: {reason or resp.status_code}"
            )
        out = resp.json()
        return {
            "message_id": "",
            "status": "sent",
            "cost": f"{out.get('parts', 1)} part(s)",
        }
