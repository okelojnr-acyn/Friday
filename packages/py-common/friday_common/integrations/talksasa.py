"""Talk Sasa SMS adapter (talksasa.com, Kenya) -- code-ready. Config
(Settings -> Integrations -> SMS (Talk Sasa)): `api_token` (secret, from
the Talk Sasa SMS dashboard), `sender_id` (Talk Sasa's free generic one or
the business's registered one; Talk Sasa requires it), `daily_cap`
(optional, read by the call site). JSON POST to
bulksms.talksasa.com/api/v3/sms/send with a Bearer token; Talk Sasa
answers HTTP 200 with {"status": "error", "message": ...} when it refuses,
so the body's status is what counts. See INTEGRATIONS.md#sms-talk-sasa.
"""

import httpx

from .base import SmsProvider

BASE = "https://bulksms.talksasa.com/api/v3"


class TalkSasaProvider(SmsProvider):
    def __init__(self, config: dict, transport: httpx.AsyncBaseTransport | None = None):
        self.token = config["api_token"]
        self.sender_id = str(config["sender_id"]).strip()
        self._transport = transport

    async def send(self, to: str, message: str) -> dict:
        # Talk Sasa wants 2547XXXXXXXX: e164() without the plus.
        body = {"recipient": to.lstrip("+"), "sender_id": self.sender_id, "type": "plain", "message": message}
        headers = {"Authorization": f"Bearer {self.token}", "Accept": "application/json"}
        async with httpx.AsyncClient(timeout=10.0, transport=self._transport) as client:
            # One retry on a 5xx, never a loop: each try may cost money.
            for attempt in (1, 2):
                resp = await client.post(f"{BASE}/sms/send", headers=headers, json=body)
                if resp.status_code < 500 or attempt == 2:
                    break
        resp.raise_for_status()
        out = resp.json()
        if out.get("status") != "success":
            raise RuntimeError(f"Talk Sasa didn't send it: {out.get('message') or 'no reason given'}")
        data = out.get("data")
        data = data[0] if isinstance(data, list) and data else data
        data = data if isinstance(data, dict) else {}
        return {"message_id": str(data.get("uid") or ""), "status": str(data.get("status") or ""), "cost": str(data.get("cost") or "")}
