"""Builds the bodies of KRA's eTIMS OSCU calls from Friday's own data:
/saveTrnsSalesOsdc (a sale or credit note) and /saveItem (a product).
Pure functions, so the same code fills the manual filing sheet and the
automated sender, and tests check them without KRA.

Amounts follow the specification's sample: an item's taxable amount is
VAT-inclusive (taxblAmt = totAmt) and taxAmt is the VAT inside it. Money
is shillings with two decimals."""

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal

from .codes import (
    CREDIT_NOTE_REFUND,
    IMPORT_STATUSES,
    PAYMENT_METHODS,
    PAYMENT_OTHER,
    PRODUCT_FINISHED,
    PRODUCT_SERVICE,
    PURCHASE_CREDIT_NOTE,
    PURCHASE_RECEIPT,
    PURCHASE_TYPE_NORMAL,
    RECEIPT_CREDIT_NOTE,
    RECEIPT_SALE,
    REG_MANUAL,
    SALES_STATUS_APPROVED,
    SALES_TYPE_NORMAL,
    STOCK_TYPES,
    TAX_TYPES,
)

# Kenya keeps UTC+3 all year (no daylight saving).
NAIROBI = timezone(timedelta(hours=3))
CODES = ("A", "B", "C", "D", "E")


def money(cents: int | Decimal) -> float:
    return float((Decimal(cents) / 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def kra_time(t: datetime) -> str:
    """yyyyMMddHHmmss in Kenyan time, as eTIMS expects."""
    return t.astimezone(NAIROBI).strftime("%Y%m%d%H%M%S")


@dataclass
class SaleLine:
    name: str
    quantity: Decimal
    unit_price_cents: int  # as rung up: VAT-inclusive when the document says so
    total_cents: int  # after discount, same VAT basis as unit_price_cents
    vat_cents: int  # VAT inside (inclusive) or on top of (exclusive) total_cents
    tax_code: str = "B"
    discount_bp: int = 0
    item_code: str = ""
    item_class: str = ""
    barcode: str = ""
    packaging_unit: str = "NT"
    quantity_unit: str = "U"


@dataclass
class SaleDocument:
    number: str  # Friday's own number, e.g. POS-20261116-AB12CD
    trader_no: int  # eTIMS invoice number: one sequence per branch
    issued_at: datetime
    lines: list[SaleLine]
    prices_include_tax: bool = True
    buyer_pin: str = ""
    buyer_name: str = ""
    payment_method: str = "cash"
    credit_note_of: int = 0  # trader_no of the sale a credit note refunds
    rates: dict[str, int] = field(default_factory=dict)  # code -> percent
    business_name: str = ""
    user: str = "friday"

    @property
    def is_credit_note(self) -> bool:
        return self.credit_note_of > 0


def line_amounts(line: SaleLine, inclusive: bool) -> dict:
    """One line's VAT-inclusive figures: before discount, the discount,
    after discount and the VAT inside."""
    qty = abs(Decimal(line.quantity)) or Decimal(1)
    total = abs(line.total_cents)
    vat = abs(line.vat_cents)
    gross = total if inclusive else total + vat
    # The undiscounted amount, on the same VAT-inclusive basis.
    if line.discount_bp and line.discount_bp < 10_000:
        before = (Decimal(gross) * 10_000 / (10_000 - line.discount_bp)).quantize(Decimal(1), rounding=ROUND_HALF_UP)
    else:
        before = Decimal(gross)
    return {
        "qty": qty,
        "price": before / qty,
        "supply": before,
        "discount": before - gross,
        "gross": Decimal(gross),
        "vat": Decimal(vat),
    }


def sale_body(doc: SaleDocument) -> dict:
    """The /saveTrnsSalesOsdc request for one sale or credit note."""
    when = kra_time(doc.issued_at)
    items = []
    taxable = {c: Decimal(0) for c in CODES}
    tax = {c: Decimal(0) for c in CODES}
    for seq, line in enumerate(doc.lines, start=1):
        code = line.tax_code if line.tax_code in CODES else "B"
        a = line_amounts(line, doc.prices_include_tax)
        taxable[code] += a["gross"]
        tax[code] += a["vat"]
        items.append(
            {
                "itemSeq": seq,
                "itemCd": line.item_code or None,
                "itemClsCd": line.item_class or None,
                "itemNm": line.name[:200],
                "bcd": line.barcode or None,
                "pkgUnitCd": line.packaging_unit or "NT",
                "pkg": float(a["qty"]),
                "qtyUnitCd": line.quantity_unit or "U",
                "qty": float(a["qty"]),
                "prc": money(a["price"]),
                "splyAmt": money(a["supply"]),
                "dcRt": round(line.discount_bp / 100, 2),
                "dcAmt": money(a["discount"]),
                "isrccCd": None,
                "isrccNm": None,
                "isrcRt": None,
                "isrcAmt": None,
                "taxTyCd": code,
                "taxblAmt": money(a["gross"]),
                "taxAmt": money(a["vat"]),
                "totAmt": money(a["gross"]),
            }
        )
    rates = {c: doc.rates.get(c, TAX_TYPES[c][1]) for c in CODES}
    body = {
        "trdInvcNo": doc.number[:50],
        "invcNo": doc.trader_no,
        "orgInvcNo": doc.credit_note_of,
        "custTin": doc.buyer_pin or None,
        "custNm": doc.buyer_name[:60] or None,
        "salesTyCd": SALES_TYPE_NORMAL,
        "rcptTyCd": RECEIPT_CREDIT_NOTE if doc.is_credit_note else RECEIPT_SALE,
        "pmtTyCd": PAYMENT_METHODS.get(doc.payment_method, PAYMENT_OTHER),
        "salesSttsCd": SALES_STATUS_APPROVED,
        "cfmDt": when,
        "salesDt": when[:8],
        "stockRlsDt": when,
        "cnclReqDt": None,
        "cnclDt": None,
        "rfdDt": when if doc.is_credit_note else None,
        "rfdRsnCd": CREDIT_NOTE_REFUND if doc.is_credit_note else None,
        "totItemCnt": len(items),
        "totTaxblAmt": money(sum(taxable.values())),
        "totTaxAmt": money(sum(tax.values())),
        "totAmt": money(sum(taxable.values())),
        "prchrAcptcYn": "N",
        "remark": None,
        "regrId": doc.user[:20],
        "regrNm": doc.user[:60],
        "modrId": doc.user[:20],
        "modrNm": doc.user[:60],
        "receipt": {
            "custTin": doc.buyer_pin or None,
            "custMblNo": None,
            "rcptPbctDt": when,
            "trdeNm": doc.business_name[:20] or None,
            "adrs": None,
            "topMsg": None,
            "btmMsg": None,
            "prchrAcptcYn": "N",
        },
        "itemList": items,
    }
    for c in CODES:
        body[f"taxblAmt{c}"] = money(taxable[c])
        body[f"taxRt{c}"] = rates[c]
        body[f"taxAmt{c}"] = money(tax[c])
    return body


@dataclass
class PurchaseDocument:
    """A purchase from a supplier (/insertTrnsPurchase): goods received, or
    a credit note from the supplier when credit_note_of is set."""

    number: int  # invcNo: our own purchase sequence per branch
    issued_at: datetime  # when the purchase was confirmed
    lines: list[SaleLine]
    supplier_pin: str = ""
    supplier_name: str = ""
    supplier_branch: str = ""
    supplier_invoice_no: int | None = None  # the supplier's eTIMS invoice number, when it has one
    prices_include_tax: bool = True
    payment_method: str = "cash"
    credit_note_of: int = 0  # our number of the purchase it returns
    received_at: datetime | None = None  # into the warehouse, when known
    rates: dict[str, int] = field(default_factory=dict)  # code -> percent
    remark: str = ""
    user: str = "friday"


def purchase_body(doc: PurchaseDocument) -> dict:
    """The /insertTrnsPurchase request (spec 3.3.7.3). Same line maths and
    tax bands as a sale, plus the supplier's details."""
    when = kra_time(doc.issued_at)
    items = []
    taxable = {c: Decimal(0) for c in CODES}
    tax = {c: Decimal(0) for c in CODES}
    for seq, line in enumerate(doc.lines, start=1):
        code = line.tax_code if line.tax_code in CODES else "B"
        a = line_amounts(line, doc.prices_include_tax)
        taxable[code] += a["gross"]
        tax[code] += a["vat"]
        items.append(
            {
                "itemSeq": seq,
                "itemCd": line.item_code or None,
                "itemClsCd": line.item_class or None,
                "itemNm": line.name[:200],
                "bcd": line.barcode or None,
                "spplrItemClsCd": None,
                "spplrItemCd": None,
                "spplrItemNm": None,
                "pkgUnitCd": line.packaging_unit or "NT",
                "pkg": float(a["qty"]),
                "qtyUnitCd": line.quantity_unit or "U",
                "qty": float(a["qty"]),
                "prc": money(a["price"]),
                "splyAmt": money(a["supply"]),
                "dcRt": round(line.discount_bp / 100, 2),
                "dcAmt": money(a["discount"]),
                "taxblAmt": money(a["gross"]),
                "taxTyCd": code,
                "taxAmt": money(a["vat"]),
                "totAmt": money(a["gross"]),
                "itemExprDt": None,
            }
        )
    rates = {c: doc.rates.get(c, TAX_TYPES[c][1]) for c in CODES}
    credit = doc.credit_note_of > 0
    body = {
        "invcNo": doc.number,
        "orgInvcNo": doc.credit_note_of,
        "spplrTin": doc.supplier_pin or None,
        "spplrBhfId": doc.supplier_branch or None,
        "spplrNm": doc.supplier_name[:60] or None,
        "spplrInvcNo": doc.supplier_invoice_no,
        "regTyCd": REG_MANUAL,
        "pchsTyCd": PURCHASE_TYPE_NORMAL,
        "rcptTyCd": PURCHASE_CREDIT_NOTE if credit else PURCHASE_RECEIPT,
        "pmtTyCd": PAYMENT_METHODS.get(doc.payment_method, PAYMENT_OTHER),
        "pchsSttsCd": SALES_STATUS_APPROVED,
        "cfmDt": when,
        "pchsDt": when[:8],
        "wrhsDt": kra_time(doc.received_at) if doc.received_at else None,
        "cnclReqDt": None,
        "cnclDt": None,
        "rfdDt": when if credit else None,
        "totItemCnt": len(items),
        "totTaxblAmt": money(sum(taxable.values())),
        "totTaxAmt": money(sum(tax.values())),
        "totAmt": money(sum(taxable.values())),
        "remark": doc.remark[:400] or None,
        "regrId": doc.user[:20],
        "regrNm": doc.user[:60],
        "modrId": doc.user[:20],
        "modrNm": doc.user[:60],
        "itemList": items,
    }
    for c in CODES:
        body[f"taxblAmt{c}"] = money(taxable[c])
        body[f"taxRt{c}"] = rates[c]
        body[f"taxAmt{c}"] = money(tax[c])
    return body


@dataclass
class StockMovement:
    """One stock in/out (/insertStockIO): opening stock, a purchase
    received, a sale, a return, an adjustment or goods discarded."""

    number: int  # sarNo: one sequence per branch, like trader_no
    kind: str  # a STOCK_* code from codes.py (4.15)
    occurred_at: datetime
    lines: list[SaleLine]
    original_number: int = 0  # orgSarNo: the movement this one reverses; 0 = itself
    prices_include_tax: bool = True
    customer_pin: str = ""
    customer_name: str = ""
    remark: str = ""
    user: str = "friday"


def stock_io_body(mv: StockMovement) -> dict:
    """The /insertStockIO request (spec 3.3.8.2). Amounts follow the sale's
    rules (line_amounts), so a sale and its stock-out add up the same."""
    if mv.kind not in STOCK_TYPES:
        raise ValueError(f"unknown stock in/out type {mv.kind!r}")
    items = []
    taxable = tax = Decimal(0)
    for seq, line in enumerate(mv.lines, start=1):
        code = line.tax_code if line.tax_code in CODES else "B"
        a = line_amounts(line, mv.prices_include_tax)
        taxable += a["gross"]
        tax += a["vat"]
        items.append(
            {
                "itemSeq": seq,
                "itemCd": line.item_code or None,
                "itemClsCd": line.item_class or None,
                "itemNm": line.name[:200],
                "bcd": line.barcode or None,
                "pkgUnitCd": line.packaging_unit or "NT",
                "pkg": float(a["qty"]),
                "qtyUnitCd": line.quantity_unit or "U",
                "qty": float(a["qty"]),
                "itemExprDt": None,
                "prc": money(a["price"]),
                "splyAmt": money(a["supply"]),
                "totDcAmt": money(a["discount"]),
                "taxblAmt": money(a["gross"]),
                "taxTyCd": code,
                "taxAmt": money(a["vat"]),
                "totAmt": money(a["gross"]),
            }
        )
    return {
        "sarNo": mv.number,
        "orgSarNo": mv.original_number or mv.number,
        "regTyCd": REG_MANUAL,
        "custTin": mv.customer_pin or None,
        "custNm": mv.customer_name[:100] or None,
        "custBhfId": None,
        "sarTyCd": mv.kind,
        "ocrnDt": kra_time(mv.occurred_at)[:8],
        "totItemCnt": len(items),
        "totTaxblAmt": money(taxable),
        "totTaxAmt": money(tax),
        "totAmt": money(taxable),
        "remark": mv.remark[:400] or None,
        "regrId": mv.user[:20],
        "regrNm": mv.user[:60],
        "modrId": mv.user[:20],
        "modrNm": mv.user[:60],
        "itemList": items,
    }


def stock_master_body(code: str, remaining: Decimal | float, user: str = "friday") -> dict:
    """The /saveStockMaster request (spec 3.3.8.3): how many of one item the
    branch holds now, after a movement."""
    return {
        "itemCd": code,
        "rsdQty": float(Decimal(str(remaining)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
        "regrId": user[:20],
        "regrNm": user[:60],
        "modrId": user[:20],
        "modrNm": user[:60],
    }


def _who(user: str) -> dict:
    return {"regrId": user[:20], "regrNm": user[:60], "modrId": user[:20], "modrNm": user[:60]}


def branch_customer_body(
    *,
    number: str,
    pin: str,
    name: str,
    address: str = "",
    phone: str = "",
    email: str = "",
    active: bool = True,
    remark: str = "",
    user: str = "friday",
) -> dict:
    """The /saveBhfCustomer request (spec 3.3.4.2): a customer of this branch."""
    return {
        "custNo": number[:9],
        "custTin": pin,
        "custNm": name[:60],
        "adrs": address[:300] or None,
        "telNo": phone[:20] or None,
        "email": email[:50] or None,
        "faxNo": None,
        "useYn": "Y" if active else "N",
        "remark": remark[:1000] or None,
        **_who(user),
    }


def branch_user_body(
    *,
    user_id: str,
    name: str,
    password: str,
    address: str = "",
    contact: str = "",
    active: bool = True,
    remark: str = "",
    user: str = "friday",
) -> dict:
    """The /saveBhfUser request (spec 3.3.4.3): a person who issues receipts
    at this branch. KRA asks for a password field; send a random one, never
    the person's Friday password."""
    return {
        "userId": user_id[:20],
        "userNm": name[:60],
        "pwd": password[:255],
        "adrs": address[:200] or None,
        "cntc": contact[:20] or None,
        "authCd": None,
        "remark": remark[:2000] or None,
        "useYn": "Y" if active else "N",
        **_who(user),
    }


def branch_insurance_body(*, code: str, name: str, rate: float, active: bool = True, user: str = "friday") -> dict:
    """The /saveBhfInsurance request (spec 3.3.4.4): an insurer this branch
    bills (pharmacies, clinics)."""
    return {
        "isrccCd": code[:10],
        "isrccNm": name[:100],
        "isrcRt": rate,
        "useYn": "Y" if active else "N",
        **_who(user),
    }


def import_item_body(
    *,
    task_code: str,
    declared_on: str,
    seq: int,
    hs_code: str,
    item_class: str,
    item_code: str,
    status: str,
    remark: str = "",
    user: str = "friday",
) -> dict:
    """The /updateImportItem request (spec 3.3.5.2): match an imported item
    from customs (selectImportItemList) to our item, approve or cancel it.
    declared_on is the customs declaration date, yyyyMMdd."""
    if status not in IMPORT_STATUSES:
        raise ValueError(f"unknown import item status {status!r}")
    return {
        "taskCd": task_code,
        "dclDe": declared_on,
        "itemSeq": seq,
        "hsCd": hs_code,
        "itemClsCd": item_class,
        "itemCd": item_code,
        "imptItemSttsCd": status,
        "remark": remark[:400] or None,
        "modrId": user[:20],
        "modrNm": user[:60],
    }


def item_code(product_type: str, packaging_unit: str, quantity_unit: str, seq: int, country: str = "KE") -> str:
    """eTIMS item code (spec 4.19): country, product type, packaging unit,
    quantity unit and a 7-digit sequence, e.g. KE2NTU0000012."""
    return f"{country}{product_type}{packaging_unit}{quantity_unit}{seq:07d}"


def item_body(
    *,
    code: str,
    name: str,
    item_class: str,
    tax_code: str,
    price_cents: int,
    is_service: bool,
    packaging_unit: str = "NT",
    quantity_unit: str = "U",
    barcode: str = "",
    user: str = "friday",
) -> dict:
    """The /saveItem request for one product."""
    price = money(price_cents)
    return {
        "itemCd": code,
        "itemClsCd": item_class,
        "itemTyCd": PRODUCT_SERVICE if is_service else PRODUCT_FINISHED,
        "itemNm": name[:200],
        "itemStdNm": None,
        "orgnNatCd": "KE",
        "pkgUnitCd": packaging_unit,
        "qtyUnitCd": quantity_unit,
        "taxTyCd": tax_code,
        "btchNo": None,
        "bcd": barcode or None,
        "dftPrc": price,
        "grpPrcL1": price,
        "grpPrcL2": price,
        "grpPrcL3": price,
        "grpPrcL4": price,
        "grpPrcL5": None,
        "addInfo": None,
        "sftyQty": None,
        "isrcAplcbYn": "N",
        "useYn": "Y",
        "regrId": user[:20],
        "regrNm": user[:60],
        "modrId": user[:20],
        "modrNm": user[:60],
    }
