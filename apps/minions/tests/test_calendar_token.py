"""Google Calendar's access token is reused until shortly before it
expires: one token call for several calendar changes. No network."""

import httpx
from friday_common.integrations import google_calendar
from friday_common.integrations.google_calendar import GoogleCalendarProvider

RealClient = httpx.AsyncClient
CONFIG = {"client_id": "c", "client_secret": "s", "refresh_token": "r"}


def _serve(monkeypatch, handler):
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: RealClient(transport=httpx.MockTransport(handler), **kw))


async def test_access_token_is_cached_until_near_expiry(monkeypatch):
    calls = {"token": 0, "events": 0}

    def handler(req):
        if req.url.host == "oauth2.googleapis.com":
            calls["token"] += 1
            return httpx.Response(200, json={"access_token": f"at-{calls['token']}", "expires_in": 3599})
        calls["events"] += 1
        assert req.headers["authorization"] == f"Bearer at-{calls['token']}"
        return httpx.Response(200, json={"id": "ev1"})

    _serve(monkeypatch, handler)
    google_calendar._token_cache.clear()
    await GoogleCalendarProvider(CONFIG).create_event("Stock take", "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z", [])
    await GoogleCalendarProvider(CONFIG).update_event("ev1", "Stock take", "2026-12-01T09:00:00Z", "2026-12-01T11:00:00Z", [])
    assert calls == {"token": 1, "events": 2}

    # Expired: the next call fetches a new token.
    key = next(iter(google_calendar._token_cache))
    google_calendar._token_cache[key] = ("at-1", 0.0)
    await GoogleCalendarProvider(CONFIG).create_event("Count", "2026-12-02T09:00:00Z", "2026-12-02T10:00:00Z", [])
    assert calls == {"token": 2, "events": 3}
