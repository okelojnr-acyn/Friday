"""KRA's lists and notices for OSCU businesses: the daily sync against a
fake KRA (KRA's own sample answers), the item-class search the product
form uses, and the notices list."""

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import httpx
from friday_common import set_org_context
from friday_common.db import get_session
from friday_common.etims import EtimsConfig, OscuClient

from app.etims_kra_lists import sync_kra_lists

CODES = [{"cdCls": "04", "cdClsNm": "TaxationType", "useYn": "Y", "dtlList": [{"cd": "B", "cdNm": "B-16.00%", "userDfnCd1": "16", "useYn": "Y"}]}]
CLASSES = [
    {"itemClsCd": "50221100", "itemClsNm": "Cereal grains", "itemClsLvl": 3, "taxTyCd": None, "useYn": "Y"},
    {"itemClsCd": "5022110801", "itemClsNm": "Maize flour", "itemClsLvl": 5, "taxTyCd": "A", "useYn": "Y"},
    {"itemClsCd": "5022110802", "itemClsNm": "Wheat flour", "itemClsLvl": 5, "taxTyCd": "B", "useYn": "Y"},
    {"itemClsCd": "5022110899", "itemClsNm": "Old flour code", "itemClsLvl": 5, "taxTyCd": "B", "useYn": "N"},
]
BRANCHES = [{"tin": "P051234567X", "bhfId": "00", "bhfNm": "Headquarter", "bhfSttsCd": "01", "hqYn": "Y"}]


def fake_kra(notices):
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        fn = request.url.path.rsplit("/", 1)[1]
        body = json.loads(request.content)
        seen.append((fn, body.get("lastReqDt")))
        data = {
            "selectCodeList": {"clsList": CODES},
            "selectItemClsList": {"itemClsList": CLASSES},
            "selectBhfList": {"bhfList": BRANCHES},
            "selectNoticeList": {"noticeList": [n for n in notices if n["regDt"] > body["lastReqDt"]]},
        }[fn]
        if fn == "selectNoticeList" and not data["noticeList"]:
            return httpx.Response(200, json={"resultCd": "001", "resultMsg": "There is no search result", "resultDt": "x", "data": None})
        return httpx.Response(200, json={"resultCd": "000", "resultMsg": "It is succeeded", "resultDt": "x", "data": data})

    client = OscuClient(EtimsConfig(tin="P051234567X", cmc_key="k"), transport=httpx.MockTransport(handler))
    return client, seen


async def _sync(org, client, now):
    async for session in get_session():
        await set_org_context(session, str(org))
        return await sync_kra_lists(session, org, client, now=now)


async def test_lists_sync_daily_and_notices_arrive_once(client, as_principal, principal):
    as_principal(replace(principal, role="admin"))
    assert (await client.get("/etims/item-classes", params={"q": "flour"})).json() == {"available": False, "items": []}

    notices = [{"noticeNo": 42, "title": "eTIMS upgrade", "cont": "Downtime on Sunday", "dtlUrl": "https://etims.kra.go.ke/n/42", "regrNm": "Administrator", "regDt": "20261220100000"}]
    kra, seen = fake_kra(notices)
    now = datetime(2026, 12, 23, 9, 0, tzinfo=UTC)
    out = await _sync(principal.org_id, kra, now)
    assert out == {"codes": 1, "item_classes": 4, "branches": 1, "notices": 1}
    assert ("selectNoticeList", "20180101000000") in seen

    # The same day: nothing asked again.
    seen.clear()
    assert await _sync(principal.org_id, kra, now + timedelta(hours=3)) == {}
    assert seen == []

    # A day later: lists refreshed, notices only after the newest one held.
    notices.append({"noticeNo": 43, "title": "New VAT codes", "cont": "...", "dtlUrl": "", "regrNm": "Administrator", "regDt": "20261223080000"})
    out = await _sync(principal.org_id, kra, now + timedelta(hours=25))
    assert out["notices"] == 1 and ("selectNoticeList", "20261220100000") in seen

    listed = (await client.get("/etims/notices")).json()
    assert [n["notice_no"] for n in listed] == [43, 42]
    assert listed[1]["title"] == "eTIMS upgrade" and listed[1]["detail_url"] == "https://etims.kra.go.ke/n/42"

    # Search: by name or code prefix, the 10-digit classes first, unused ones hidden.
    found = (await client.get("/etims/item-classes", params={"q": "flour"})).json()
    assert found["available"] and [i["code"] for i in found["items"]] == ["5022110801", "5022110802"]
    assert found["items"][0] == {"code": "5022110801", "name": "Maize flour", "level": 5, "tax_type": "A"}
    by_code = (await client.get("/etims/item-classes", params={"q": "502211"})).json()["items"]
    assert [i["code"] for i in by_code] == ["5022110801", "5022110802", "50221100"]
    assert (await client.get("/etims/item-classes", params={"q": "f"})).json()["items"] == []  # too short
    assert (await client.get("/etims/item-classes", params={"q": "100%"})).json()["items"] == []


async def test_notices_are_for_admins(client, as_principal, principal):
    as_principal(replace(principal, role="member"))
    assert (await client.get("/etims/notices")).status_code == 403
    # Anyone who edits products may search item classes.
    assert (await client.get("/etims/item-classes", params={"q": "flour"})).status_code == 200
