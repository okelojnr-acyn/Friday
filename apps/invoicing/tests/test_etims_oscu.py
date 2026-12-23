"""The eTIMS library against KRA's OSCU v2.0 specification: request
shape, headers, result codes. No database and no KRA needed."""

import json
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest
from friday_common.etims import (
    EtimsConfig,
    EtimsError,
    OscuClient,
    PurchaseDocument,
    SaleDocument,
    SaleLine,
    StockMovement,
    branch_customer_body,
    branch_insurance_body,
    branch_user_body,
    import_item_body,
    is_kra_pin,
    item_body,
    item_code,
    normalize_pin,
    purchase_body,
    sale_body,
    stock_io_body,
    stock_master_body,
)
from friday_common.etims.codes import STOCK_PURCHASE, STOCK_SALE


def test_kra_pin_format():
    assert is_kra_pin("P051234567X")
    assert is_kra_pin(" a123456789z ")
    assert normalize_pin(" p051 234567x") == "P051234567X"
    assert not is_kra_pin("B051234567X")  # A or P only
    assert not is_kra_pin("P05123456X")  # nine digits
    assert not is_kra_pin("")


def two_line_sale(**kw) -> SaleDocument:
    # KRA's own sample: 2 x 3,500 and 1 x 3,500, both tax type B,
    # prices with VAT inside (here 16%).
    return SaleDocument(
        number="POS-20261116-AB12CD",
        trader_no=123,
        issued_at=datetime(2026, 11, 16, 9, 30, tzinfo=UTC),
        lines=[
            SaleLine(name="Sugar 1kg", quantity=Decimal(2), unit_price_cents=350000, total_cents=700000, vat_cents=96552, tax_code="B", item_code="KE2NTKG0000001", item_class="5059690800", quantity_unit="KG"),
            SaleLine(name="Bread", quantity=Decimal(1), unit_price_cents=350000, total_cents=350000, vat_cents=48276, tax_code="B"),
        ],
        rates={"B": 16, "E": 8},
        **kw,
    )


def test_sale_body_follows_the_specification():
    body = sale_body(two_line_sale(buyer_pin="P051234567X", buyer_name="Duka Ltd", payment_method="mpesa"))
    assert body["invcNo"] == 123 and body["orgInvcNo"] == 0
    assert body["trdInvcNo"] == "POS-20261116-AB12CD"
    assert body["rcptTyCd"] == "S" and body["salesTyCd"] == "N" and body["salesSttsCd"] == "02"
    assert body["pmtTyCd"] == "06"  # mobile money
    assert body["custTin"] == "P051234567X" and body["receipt"]["custTin"] == "P051234567X"
    # Kenyan time: 09:30 UTC is 12:30 in Nairobi.
    assert body["cfmDt"] == "20261116123000" and body["salesDt"] == "20261116"
    assert body["totItemCnt"] == 2
    assert body["taxblAmtB"] == 10500.0 and body["taxAmtB"] == 1448.28 and body["taxRtB"] == 16
    assert body["taxblAmtA"] == 0 and body["taxRtE"] == 8
    assert body["totTaxblAmt"] == 10500.0 and body["totAmt"] == 10500.0 and body["totTaxAmt"] == 1448.28
    first = body["itemList"][0]
    assert first["itemSeq"] == 1 and first["qty"] == 2.0 and first["prc"] == 3500.0
    assert first["splyAmt"] == 7000.0 and first["taxblAmt"] == 7000.0 and first["taxAmt"] == 965.52
    assert first["qtyUnitCd"] == "KG" and first["itemCd"] == "KE2NTKG0000001"
    assert body["itemList"][1]["qtyUnitCd"] == "U"
    json.dumps(body)  # serialisable as sent


def test_prices_without_vat_and_a_discount():
    doc = SaleDocument(
        number="INV-1",
        trader_no=7,
        issued_at=datetime(2026, 11, 16, tzinfo=UTC),
        prices_include_tax=False,
        lines=[SaleLine(name="Rice", quantity=Decimal(1), unit_price_cents=100000, total_cents=90000, vat_cents=14400, discount_bp=1000, tax_code="B")],
    )
    item = sale_body(doc)["itemList"][0]
    # 900 + 144 VAT = 1,044 after a 10% discount on 1,160.
    assert item["taxblAmt"] == 1044.0 and item["taxAmt"] == 144.0
    assert item["splyAmt"] == 1160.0 and item["dcAmt"] == 116.0 and item["dcRt"] == 10.0


def test_credit_note_refers_to_the_sale():
    body = sale_body(two_line_sale(credit_note_of=123))
    assert body["rcptTyCd"] == "R" and body["orgInvcNo"] == 123 and body["rfdRsnCd"] == "06"
    # Amounts are positive on a credit note even though Friday's return lines are negative.
    neg = two_line_sale(credit_note_of=123)
    for line in neg.lines:
        line.total_cents, line.vat_cents, line.quantity = -line.total_cents, -line.vat_cents, -line.quantity
    assert sale_body(neg)["totAmt"] == 10500.0


def test_item_code_and_body():
    assert item_code("2", "NT", "U", 12) == "KE2NTU0000012"
    body = item_body(code="KE2NTU0000012", name="Bread", item_class="5022110801", tax_code="B", price_cents=6500, is_service=False)
    assert body["itemTyCd"] == "2" and body["dftPrc"] == 65.0 and body["taxTyCd"] == "B" and body["useYn"] == "Y"


def test_stock_io_body_matches_kras_sample():
    # KRA's /insertStockIO sample: two items, 10 x 3,500 each, tax type B,
    # VAT inside (the sample's 5,338.98 is 18/118 of 35,000).
    line = lambda code, name: SaleLine(
        name=name, quantity=Decimal(10), unit_price_cents=350000, total_cents=3500000, vat_cents=533898,
        item_code=code, item_class="5059690800",
    )
    mv = StockMovement(number=2, kind=STOCK_SALE, occurred_at=datetime(2020, 1, 26, 9, 0, tzinfo=UTC),
                       lines=[line("KE1NTXU0000001", "test item 1"), line("KE1NTXU0000002", "test item 2")],
                       customer_pin="A123456789Z", user="Test")
    body = stock_io_body(mv)
    assert {k: body[k] for k in ("sarNo", "orgSarNo", "regTyCd", "custTin", "sarTyCd", "ocrnDt", "totItemCnt")} == {
        "sarNo": 2, "orgSarNo": 2, "regTyCd": "M", "custTin": "A123456789Z", "sarTyCd": "11", "ocrnDt": "20200126", "totItemCnt": 2,
    }
    assert body["totTaxblAmt"] == 70000.0 and body["totTaxAmt"] == 10677.96 and body["totAmt"] == 70000.0
    first = body["itemList"][0]
    assert first == {
        "itemSeq": 1, "itemCd": "KE1NTXU0000001", "itemClsCd": "5059690800", "itemNm": "test item 1", "bcd": None,
        "pkgUnitCd": "NT", "pkg": 10.0, "qtyUnitCd": "U", "qty": 10.0, "itemExprDt": None, "prc": 3500.0,
        "splyAmt": 35000.0, "totDcAmt": 0.0, "taxblAmt": 35000.0, "taxTyCd": "B", "taxAmt": 5338.98, "totAmt": 35000.0,
    }
    assert body["regrId"] == body["modrNm"] == "Test"


def test_stock_reversal_and_bad_type():
    line = SaleLine(name="Rice 2kg", quantity=Decimal(3), unit_price_cents=30000, total_cents=90000, vat_cents=0, tax_code="A")
    back = stock_io_body(StockMovement(number=7, original_number=5, kind=STOCK_PURCHASE,
                                       occurred_at=datetime(2026, 12, 23, 21, 30, tzinfo=UTC), lines=[line]))
    # 21:30 UTC is already the 24th in Nairobi.
    assert back["orgSarNo"] == 5 and back["sarTyCd"] == "02" and back["ocrnDt"] == "20261224" and back["custTin"] is None
    with pytest.raises(ValueError):
        stock_io_body(StockMovement(number=1, kind="99", occurred_at=datetime.now(UTC), lines=[line]))


def test_stock_master_body():
    assert stock_master_body("KE1NTXU0000002", 10, user="Test") == {
        "itemCd": "KE1NTXU0000002", "rsdQty": 10.0, "regrId": "Test", "regrNm": "Test", "modrId": "Test", "modrNm": "Test",
    }
    assert stock_master_body("X", Decimal("2.005"))["rsdQty"] == 2.01


async def test_client_saves_stock():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={"resultCd": "000", "resultMsg": "It is succeeded", "resultDt": "20261223120000", "data": None})

    client = OscuClient(EtimsConfig(tin="P051234567X", cmc_key="k"), transport=kra(handler))
    await client.save_stock_master(stock_master_body("KE1NTXU0000002", 4))
    line = SaleLine(name="Rice", quantity=Decimal(1), unit_price_cents=100, total_cents=100, vat_cents=0)
    await client.save_stock_io(stock_io_body(StockMovement(number=1, kind=STOCK_SALE, occurred_at=datetime.now(UTC), lines=[line])))
    assert [c[0] for c in calls] == ["/etims-api/saveStockMaster", "/etims-api/insertStockIO"]
    assert calls[0][1]["tin"] == "P051234567X" and calls[0][1]["rsdQty"] == 4.0


def test_purchase_body_matches_kras_sample():
    # KRA's /insertTrnsPurchase sample: 2 x 3,500 and 1 x 3,500, type B; the
    # sample's VAT figures (1,260 and 630) are given as they are.
    lines = [
        SaleLine(name="test item 1", quantity=Decimal(2), unit_price_cents=350000, total_cents=700000, vat_cents=126000,
                 item_code="KE1NTXU0000001", item_class="5059690800"),
        SaleLine(name="test item 2", quantity=Decimal(1), unit_price_cents=350000, total_cents=350000, vat_cents=63000,
                 item_code="KE1NTXU0000002", item_class="5022110801"),
    ]
    doc = PurchaseDocument(number=1, issued_at=datetime(2020, 1, 27, 18, 3, tzinfo=UTC), lines=lines,
                           supplier_pin="A123456789Z", rates={"B": 18}, user="Test")
    body = purchase_body(doc)
    want = {"invcNo": 1, "orgInvcNo": 0, "spplrTin": "A123456789Z", "spplrBhfId": None, "spplrNm": None, "spplrInvcNo": None,
            "regTyCd": "M", "pchsTyCd": "N", "rcptTyCd": "P", "pmtTyCd": "01", "pchsSttsCd": "02",
            "cfmDt": "20200127210300", "pchsDt": "20200127", "wrhsDt": None, "rfdDt": None, "totItemCnt": 2,
            "taxblAmtB": 10500.0, "taxRtB": 18, "taxAmtB": 1890.0, "taxblAmtA": 0.0,
            "totTaxblAmt": 10500.0, "totTaxAmt": 1890.0, "totAmt": 10500.0}
    assert {k: body[k] for k in want} == want
    assert body["itemList"][0] == {
        "itemSeq": 1, "itemCd": "KE1NTXU0000001", "itemClsCd": "5059690800", "itemNm": "test item 1", "bcd": None,
        "spplrItemClsCd": None, "spplrItemCd": None, "spplrItemNm": None, "pkgUnitCd": "NT", "pkg": 2.0,
        "qtyUnitCd": "U", "qty": 2.0, "prc": 3500.0, "splyAmt": 7000.0, "dcRt": 0, "dcAmt": 0.0,
        "taxblAmt": 7000.0, "taxTyCd": "B", "taxAmt": 1260.0, "totAmt": 7000.0, "itemExprDt": None,
    }


def test_purchase_credit_note_and_supplier_details():
    line = SaleLine(name="Rice 2kg", quantity=Decimal(1), unit_price_cents=30000, total_cents=30000, vat_cents=0, tax_code="A")
    when = datetime(2026, 12, 23, 9, 0, tzinfo=UTC)
    body = purchase_body(PurchaseDocument(number=4, credit_note_of=3, issued_at=when, received_at=when, lines=[line],
                                          supplier_pin="P051234567X", supplier_name="Mama Mboga Wholesale",
                                          supplier_branch="01", supplier_invoice_no=88, payment_method="mpesa"))
    assert body["rcptTyCd"] == "R" and body["orgInvcNo"] == 3 and body["rfdDt"] == "20261223120000"
    assert body["wrhsDt"] == "20261223120000" and body["spplrInvcNo"] == 88 and body["spplrBhfId"] == "01"
    assert body["taxblAmtA"] == 300.0 and body["taxAmtA"] == 0.0


async def test_client_purchases_and_supplier_sales():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        if request.url.path.endswith("selectTrnsPurchaseSalesList"):
            if json.loads(request.content)["lastReqDt"] == "20990101000000":
                return httpx.Response(200, json={"resultCd": "001", "resultMsg": "There is no search result", "resultDt": "x", "data": None})
            return httpx.Response(200, json={"resultCd": "000", "resultMsg": "ok", "resultDt": "x",
                                             "data": {"saleList": [{"spplrTin": "A123456789Z", "spplrInvcNo": 2}]}})
        return httpx.Response(200, json={"resultCd": "000", "resultMsg": "ok", "resultDt": "x", "data": None})

    client = OscuClient(EtimsConfig(tin="P051234567X", cmc_key="k"), transport=kra(handler))
    line = SaleLine(name="Rice", quantity=Decimal(1), unit_price_cents=100, total_cents=100, vat_cents=0)
    await client.save_purchase(purchase_body(PurchaseDocument(number=1, issued_at=datetime.now(UTC), lines=[line])))
    assert (await client.supplier_sales("20261201000000"))[0]["spplrInvcNo"] == 2
    assert await client.supplier_sales("20990101000000") == []
    assert seen == ["/etims-api/insertTrnsPurchase", "/etims-api/selectTrnsPurchaseSalesList", "/etims-api/selectTrnsPurchaseSalesList"]


def test_branch_and_import_bodies_match_kras_samples():
    assert branch_customer_body(number="999991113", pin="A123456789Z", name="Taxpayer1113", user="Test") == {
        "custNo": "999991113", "custTin": "A123456789Z", "custNm": "Taxpayer1113", "adrs": None, "telNo": None,
        "email": None, "faxNo": None, "useYn": "Y", "remark": None,
        "regrId": "Test", "regrNm": "Test", "modrId": "Test", "modrNm": "Test",
    }
    assert branch_user_body(user_id="userId3", name="User Name3", password="12341234", user="Test") == {
        "userId": "userId3", "userNm": "User Name3", "pwd": "12341234", "adrs": None, "cntc": None, "authCd": None,
        "remark": None, "useYn": "Y", "regrId": "Test", "regrNm": "Test", "modrId": "Test", "modrNm": "Test",
    }
    assert branch_insurance_body(code="ISRCC01", name="ISRCCNAME", rate=20, user="Test") == {
        "isrccCd": "ISRCC01", "isrccNm": "ISRCCNAME", "isrcRt": 20, "useYn": "Y",
        "regrId": "Test", "regrNm": "Test", "modrId": "Test", "modrNm": "Test",
    }
    assert import_item_body(task_code="2231943", declared_on="20191217", seq=1, hs_code="1231531231",
                            item_class="5022110801", item_code="KE1NTXU0000001", status="1", remark="remark", user="Test") == {
        "taskCd": "2231943", "dclDe": "20191217", "itemSeq": 1, "hsCd": "1231531231", "itemClsCd": "5022110801",
        "itemCd": "KE1NTXU0000001", "imptItemSttsCd": "1", "remark": "remark", "modrId": "Test", "modrNm": "Test",
    }
    assert branch_customer_body(number="1", pin="P051234567X", name="Duka", active=False)["useYn"] == "N"
    with pytest.raises(ValueError):
        import_item_body(task_code="t", declared_on="20261223", seq=1, hs_code="h", item_class="c", item_code="i", status="9")


async def test_client_lists_and_branch_saves():
    lists = {"selectNoticeList": "noticeList", "selectItemClsList": "itemClsList", "selectItemList": "itemList",
             "selectBhfList": "bhfList", "selectImportItemList": "itemList", "selectStockMoveList": "stockList"}
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        fn = request.url.path.rsplit("/", 1)[1]
        body = json.loads(request.content)
        seen.append((fn, body.get("lastReqDt")))
        if fn in lists:
            if body["lastReqDt"] == "20990101000000":
                return httpx.Response(200, json={"resultCd": "001", "resultMsg": "There is no search result", "resultDt": "x", "data": None})
            return httpx.Response(200, json={"resultCd": "000", "resultMsg": "ok", "resultDt": "x", "data": {lists[fn]: [{"fn": fn}]}})
        return httpx.Response(200, json={"resultCd": "000", "resultMsg": "ok", "resultDt": "x", "data": None})

    c = OscuClient(EtimsConfig(tin="P051234567X", cmc_key="k"), transport=kra(handler))
    for method, fn in [(c.notices, "selectNoticeList"), (c.item_classes, "selectItemClsList"), (c.items, "selectItemList"),
                       (c.branches, "selectBhfList"), (c.import_items, "selectImportItemList"), (c.stock_moves, "selectStockMoveList")]:
        assert await method("20261201000000") == [{"fn": fn}]
        assert await method("20990101000000") == []
    await c.save_branch_customer(branch_customer_body(number="1", pin="A123456789Z", name="Buyer"))
    await c.save_branch_user(branch_user_body(user_id="u1", name="Cashier", password="x"))
    await c.save_branch_insurance(branch_insurance_body(code="NHIF", name="SHA", rate=100))
    await c.update_import_item(import_item_body(task_code="t", declared_on="20261223", seq=1, hs_code="h",
                                                item_class="c", item_code="i", status="3"))
    assert [f for f, _ in seen[-4:]] == ["saveBhfCustomer", "saveBhfUser", "saveBhfInsurance", "updateImportItem"]
    assert len(seen) == 16


def kra(handler):
    return httpx.MockTransport(handler)


async def test_client_sends_the_headers_and_reads_the_result():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["headers"] = request.headers
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"resultCd": "000", "resultMsg": "It is succeeded", "resultDt": "20261116123000", "data": {"curRcptNo": 1, "totRcptNo": 1, "intrlData": "EAHSAV6ECUUXSY6PCCJYAUP6MI", "rcptSign": "QUII27MATATSHFRB", "sdcDateTime": "20261116123001"}})

    cfg = EtimsConfig(tin="P051234567X", branch_id="00", environment="sandbox", cmc_key="k")
    out = await OscuClient(cfg, transport=kra(handler)).save_sale(sale_body(two_line_sale()))
    assert seen["url"] == "https://etims-api-sbx.kra.go.ke/etims-api/saveTrnsSalesOsdc"
    assert seen["headers"]["tin"] == "P051234567X" and seen["headers"]["bhfId"] == "00" and seen["headers"]["cmcKey"] == "k"
    assert seen["body"]["tin"] == "P051234567X" and seen["body"]["bhfId"] == "00"
    assert out["rcptSign"] == "QUII27MATATSHFRB"


async def test_client_errors_and_customer_lookup():
    def refuse(request):
        return httpx.Response(200, json={"resultCd": "910", "resultMsg": "Request parameter error"})

    cfg = EtimsConfig(tin="P051234567X", cmc_key="k")
    with pytest.raises(EtimsError) as err:
        await OscuClient(cfg, transport=kra(refuse)).save_sale({})
    assert err.value.code == "910"

    def none_found(request):
        return httpx.Response(200, json={"resultCd": "001", "resultMsg": "There is no search result", "data": None})

    assert await OscuClient(cfg, transport=kra(none_found)).lookup_customer("A123456789Z") is None

    def found(request):
        assert json.loads(request.content)["custmTin"] == "A123456789Z"
        return httpx.Response(200, json={"resultCd": "000", "data": {"custList": [{"tin": "A123456789Z", "taxprNm": "TAXPAYER1", "taxprSttsCd": "A"}]}})

    who = await OscuClient(cfg, transport=kra(found)).lookup_customer("A123456789Z")
    assert who["taxprNm"] == "TAXPAYER1"

    def down(request):
        raise httpx.ConnectError("no route")

    with pytest.raises(EtimsError) as err:
        await OscuClient(cfg, transport=kra(down)).lookup_customer("A123456789Z")
    assert err.value.code == ""


def test_vscu_uses_the_local_address():
    cfg = EtimsConfig(tin="P051234567X", mode="vscu", vscu_url="http://192.168.1.20:8088/")
    assert cfg.base_url == "http://192.168.1.20:8088"
