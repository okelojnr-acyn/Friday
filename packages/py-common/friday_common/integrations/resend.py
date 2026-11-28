"""Resend adapter -- code-ready. Needs an `api_key` (`re_...`) in the
org's stored config (Apps & integrations -> Resend), and a `from_email`
on a domain verified in Resend. Without it the sender is Resend's
`onboarding@resend.dev`, which only delivers to the Resend account
owner's own address: customers get nothing, and Resend answers 403,
which `send` turns into a message saying what to fix. Talks to Resend's REST API directly over `httpx`, consistent
with this package's "no vendor SDK" posture (see stripe.py). See
INTEGRATIONS.md#resend for the full connect flow and the one real call
site (apps/invoicing/app/main.py's set_invoice_status, on "sent").
"""

import httpx

from .base import EmailProvider

RESEND_API_BASE = "https://api.resend.com"


class ResendProvider(EmailProvider):
    def __init__(self, config: dict):
        self.api_key = config["api_key"]
        # `or`: the settings form saves an untouched optional field as "".
        self.from_email = config.get("from_email") or "Friday <onboarding@resend.dev>"

    async def send(self, to: str, subject: str, html: str) -> dict:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                f"{RESEND_API_BASE}/emails",
                headers={"Authorization": f"Bearer {self.api_key}"},
                json={"from": self.from_email, "to": [to], "subject": subject, "html": html},
            )
            if resp.status_code == 403:
                raise RuntimeError(
                    "Resend refused the email (403): verify your domain in Resend and set the From address "
                    "in Apps & integrations"
                )
            resp.raise_for_status()
            return resp.json()
