"""Africa's Talking SMS adapter -- code-ready. Config (Settings ->
Integrations -> SMS (Africa's Talking)): `username` (the AT app's
username; "sandbox" uses AT's free sandbox), `api_key` (secret),
`sender_id` (optional: an approved alphanumeric sender ID or short code;
empty sends from AT's shared one), `daily_cap` (optional, texts per day,
default 200; read by the call site). Form-encoded POST to /version1/messaging
with the `apiKey` header, the same request AT's own SDKs send. See
INTEGRATIONS.md#sms-africas-talking and apps/invoicing/app/sms.py.
"""

import re

import httpx

from .base import SmsProvider

LIVE = "https://api.africastalking.com"
SANDBOX = "https://api.sandbox.africastalking.com"
# Processed, Sent, Queued; anything else (403 InvalidPhoneNumber, 405
# InsufficientBalance...) wasn't sent.
ACCEPTED = (100, 101, 102)


def e164(raw: str, country: str = "254") -> str:
    """+254712345678 from 0712 345 678, 254712..., +254..., 00254... or
    712345678; "" when it isn't a phone number (wrong length, letters, a
    Kenyan number that isn't a mobile)."""
    s = re.sub(r"[\s().-]", "", raw or "")
    if s.startswith("00"):
        s = "+" + s[2:]
    if s.startswith("+"):
        d = s[1:]
    elif s.startswith("0"):
        d = country + s[1:]
    elif s.startswith(country):
        d = s
    else:
        d = country + s
    if not d.isdigit() or not 10 <= len(d) <= 15:
        return ""
    if d.startswith("254") and not re.fullmatch(r"254[17]\d{8}", d):
        return ""
    return "+" + d


def fit_sms(text: str, limit: int = 160) -> str:
    """One SMS part (160 GSM-7 characters): longer text is cut with "..."."""
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 3].rstrip() + "..."


class AfricasTalkingProvider(SmsProvider):
    def __init__(self, config: dict, transport: httpx.AsyncBaseTransport | None = None):
        self.username = str(config["username"]).strip()
        self.api_key = config["api_key"]
        self.sender_id = str(config.get("sender_id") or "").strip()
        self.base = SANDBOX if self.username == "sandbox" else LIVE
        self._transport = transport

    async def send(self, to: str, message: str) -> dict:
        data = {"username": self.username, "to": to, "message": message}
        if self.sender_id:
            data["from"] = self.sender_id
        headers = {"apiKey": self.api_key, "Accept": "application/json"}
        async with httpx.AsyncClient(timeout=10.0, transport=self._transport) as client:
            # One retry on a 5xx, never a loop: each try may cost money.
            for attempt in (1, 2):
                resp = await client.post(f"{self.base}/version1/messaging", headers=headers, data=data)
                if resp.status_code < 500 or attempt == 2:
                    break
        resp.raise_for_status()
        recipients = (resp.json().get("SMSMessageData") or {}).get("Recipients") or []
        if not recipients or recipients[0].get("statusCode") not in ACCEPTED:
            why = recipients[0].get("status") if recipients else resp.json().get("SMSMessageData", {}).get("Message")
            raise RuntimeError(f"Africa's Talking didn't send it: {why or 'no recipient'}")
        r = recipients[0]
        return {"message_id": r.get("messageId", ""), "status": r.get("status", ""), "cost": r.get("cost", "")}
