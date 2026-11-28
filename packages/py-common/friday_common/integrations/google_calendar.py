"""Google Calendar adapter -- code-ready. Needs `client_id`,
`client_secret`, and `refresh_token` in the org's stored config (Settings
-> Integrations -> Google Calendar); the refresh_token is obtained
through the real OAuth2 consent flow this now has
(`kernel/internal/integrations/google_oauth.go`'s `GoogleOAuthStart`/
`GoogleOAuthCallback`), not pasted in by hand -- same
bring-your-own-credentials posture as Stripe/Slack, just with an extra
step to get the one field that can't be a plain static key. See
INTEGRATIONS.md#google-calendar for the admin-facing side of this.

Talks to Google's REST API directly over `httpx` rather than any Google
API client library, consistent with this package's "no dependency we
don't need" posture (see `stripe.py`). The access token (about an hour)
is cached per process until a minute before it expires, so a calendar
change costs one Google call, not two.
"""

import hashlib
import time

import httpx

from .base import CalendarProvider

GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"

# sha256(client_id, refresh_token) -> (access_token, monotonic expiry).
# Keyed by a hash so the refresh token itself isn't a dict key; a new
# consent (new refresh token) gets a new entry.
_token_cache: dict[str, tuple[str, float]] = {}


class GoogleCalendarProvider(CalendarProvider):
    def __init__(self, config: dict):
        self.client_id = config["client_id"]
        self.client_secret = config["client_secret"]
        self.refresh_token = config["refresh_token"]

    async def _access_token(self, client: httpx.AsyncClient) -> str:
        key = hashlib.sha256(f"{self.client_id}:{self.refresh_token}".encode()).hexdigest()
        cached = _token_cache.get(key)
        if cached and cached[1] > time.monotonic():
            return cached[0]
        resp = await client.post(
            GOOGLE_TOKEN_URL,
            data={
                "client_id": self.client_id,
                "client_secret": self.client_secret,
                "refresh_token": self.refresh_token,
                "grant_type": "refresh_token",
            },
        )
        resp.raise_for_status()
        body = resp.json()
        _token_cache[key] = (body["access_token"], time.monotonic() + int(body.get("expires_in", 3600)) - 60)
        return body["access_token"]

    async def create_event(self, title: str, start_iso: str, end_iso: str, attendees: list[str]) -> dict:
        async with httpx.AsyncClient(timeout=10.0) as client:
            access_token = await self._access_token(client)
            resp = await client.post(
                GOOGLE_EVENTS_URL,
                headers={"Authorization": f"Bearer {access_token}"},
                json={
                    "summary": title,
                    "start": {"dateTime": start_iso},
                    "end": {"dateTime": end_iso},
                    "attendees": [{"email": email} for email in attendees],
                },
            )
            resp.raise_for_status()
            return resp.json()

    async def update_event(self, event_id: str, title: str, start_iso: str, end_iso: str, attendees: list[str]) -> dict:
        async with httpx.AsyncClient(timeout=10.0) as client:
            access_token = await self._access_token(client)
            resp = await client.patch(
                f"{GOOGLE_EVENTS_URL}/{event_id}",
                headers={"Authorization": f"Bearer {access_token}"},
                json={
                    "summary": title,
                    "start": {"dateTime": start_iso},
                    "end": {"dateTime": end_iso},
                    "attendees": [{"email": email} for email in attendees],
                },
            )
            resp.raise_for_status()
            return resp.json()

    async def delete_event(self, event_id: str) -> None:
        async with httpx.AsyncClient(timeout=10.0) as client:
            access_token = await self._access_token(client)
            resp = await client.delete(
                f"{GOOGLE_EVENTS_URL}/{event_id}",
                headers={"Authorization": f"Bearer {access_token}"},
            )
            # Google returns 410 Gone for an event already deleted on its
            # side (e.g. an attendee or the organizer removed it directly
            # in Google Calendar) -- treat that the same as success rather
            # than failing a delete that, from this app's perspective,
            # already got what it wanted.
            if resp.status_code != 410:
                resp.raise_for_status()
