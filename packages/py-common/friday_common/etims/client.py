"""A client for KRA's eTIMS OSCU API (OSCU Specification Document v2.0).

Every call is a JSON POST to {server}/{function}. The taxpayer PIN,
branch ID and the CMC key (from device initialisation) go in the
request headers `tin`, `bhfId` and `cmcKey`, and the PIN and branch are
repeated in the body. Every reply has resultCd ("000" = succeeded),
resultMsg, resultDt and data.

Nothing here runs unless a server sets ETIMS_AUTOMATION=1 (production
checks); until then sales are filed by hand in the eTIMS portal.
"""

from dataclasses import dataclass
from typing import Any

import httpx

from .codes import RESULT_NO_RESULT, RESULT_OK, SERVERS


class EtimsError(Exception):
    """KRA answered with a result code other than success, or could not
    be reached. `code` is KRA's resultCd ("" when unreachable)."""

    def __init__(self, code: str, message: str):
        super().__init__(f"{code or 'unreachable'}: {message}")
        self.code = code
        self.message = message


@dataclass
class EtimsConfig:
    tin: str
    branch_id: str = "00"
    environment: str = "sandbox"
    cmc_key: str = ""
    device_serial: str = ""
    mode: str = "oscu"
    vscu_url: str = ""

    @classmethod
    def from_kernel(cls, cfg: dict) -> "EtimsConfig":
        return cls(
            tin=cfg.get("tax_pin", ""),
            branch_id=cfg.get("branch_id") or "00",
            environment=cfg.get("environment") or "sandbox",
            cmc_key=cfg.get("cmc_key", ""),
            device_serial=cfg.get("device_serial", ""),
            mode=cfg.get("mode") or "oscu",
            vscu_url=cfg.get("vscu_url", ""),
        )

    @property
    def base_url(self) -> str:
        # VSCU exposes the same functions on the business's own network.
        if self.mode == "vscu" and self.vscu_url:
            return self.vscu_url.rstrip("/")
        return SERVERS[self.environment]


class OscuClient:
    def __init__(self, config: EtimsConfig, transport: httpx.AsyncBaseTransport | None = None, timeout: float = 20.0):
        self.config = config
        self._transport = transport
        self._timeout = timeout

    async def _call(self, function: str, body: dict[str, Any], *, allow_empty: bool = False) -> Any:
        c = self.config
        payload = {"tin": c.tin, "bhfId": c.branch_id, **body}
        headers = {"tin": c.tin, "bhfId": c.branch_id, "cmcKey": c.cmc_key, "Content-Type": "application/json"}
        try:
            async with httpx.AsyncClient(transport=self._transport, timeout=self._timeout) as http:
                resp = await http.post(f"{c.base_url}/{function}", json=payload, headers=headers)
        except httpx.HTTPError as exc:
            raise EtimsError("", f"could not reach eTIMS: {exc}") from exc
        try:
            out = resp.json()
        except ValueError as exc:
            raise EtimsError("", f"eTIMS answered HTTP {resp.status_code} without JSON") from exc
        code = str(out.get("resultCd", ""))
        if code == RESULT_OK or (allow_empty and code == RESULT_NO_RESULT):
            return out.get("data")
        raise EtimsError(code, str(out.get("resultMsg", "")))

    async def initialize(self) -> dict:
        """/selectInitOsdcInfo: activates the device; the reply carries
        the CMC key every other call needs."""
        data = await self._call("selectInitOsdcInfo", {"dvcSrlNo": self.config.device_serial})
        return (data or {}).get("info", {})

    async def lookup_customer(self, pin: str) -> dict | None:
        """/selectCustomer: the taxpayer registered to a PIN, or None."""
        data = await self._call("selectCustomer", {"custmTin": pin}, allow_empty=True)
        found = (data or {}).get("custList") or []
        return found[0] if found else None

    async def codes(self, last_request: str = "20180101000000") -> list[dict]:
        """/selectCodeList: standard codes changed since last_request."""
        data = await self._call("selectCodeList", {"lastReqDt": last_request}, allow_empty=True)
        return (data or {}).get("clsList") or []

    async def save_item(self, item: dict) -> None:
        """/saveItem: registers a product before it can be sold."""
        await self._call("saveItem", item)

    async def _list(self, function: str, key: str, last_request: str) -> list[dict]:
        """A KRA list call that takes lastReqDt (yyyyMMddHHmmss): what changed
        since then, [] when nothing did."""
        data = await self._call(function, {"lastReqDt": last_request}, allow_empty=True)
        return (data or {}).get(key) or []

    async def notices(self, last_request: str = "20180101000000") -> list[dict]:
        """/selectNoticeList: KRA's notices to this taxpayer."""
        return await self._list("selectNoticeList", "noticeList", last_request)

    async def item_classes(self, last_request: str = "20180101000000") -> list[dict]:
        """/selectItemClsList: KRA's item classification codes (itemClsCd)."""
        return await self._list("selectItemClsList", "itemClsList", last_request)

    async def items(self, last_request: str = "20180101000000") -> list[dict]:
        """/selectItemList: the items this branch has registered with KRA."""
        return await self._list("selectItemList", "itemList", last_request)

    async def branches(self, last_request: str = "20180101000000") -> list[dict]:
        """/selectBhfList: the taxpayer's branches as KRA knows them."""
        return await self._list("selectBhfList", "bhfList", last_request)

    async def import_items(self, last_request: str = "20180101000000") -> list[dict]:
        """/selectImportItemList: imported goods declared at customs, to match."""
        return await self._list("selectImportItemList", "itemList", last_request)

    async def stock_moves(self, last_request: str = "20180101000000") -> list[dict]:
        """/selectStockMoveList: stock moved to this branch by another branch."""
        return await self._list("selectStockMoveList", "stockList", last_request)

    async def save_branch_customer(self, body: dict) -> None:
        """/saveBhfCustomer (branch_customer_body)."""
        await self._call("saveBhfCustomer", body)

    async def save_branch_user(self, body: dict) -> None:
        """/saveBhfUser (branch_user_body)."""
        await self._call("saveBhfUser", body)

    async def save_branch_insurance(self, body: dict) -> None:
        """/saveBhfInsurance (branch_insurance_body)."""
        await self._call("saveBhfInsurance", body)

    async def update_import_item(self, body: dict) -> None:
        """/updateImportItem (import_item_body)."""
        await self._call("updateImportItem", body)

    async def save_purchase(self, body: dict) -> None:
        """/insertTrnsPurchase: one purchase or supplier credit note (purchase_body)."""
        await self._call("insertTrnsPurchase", body)

    async def supplier_sales(self, last_request: str = "20180101000000") -> list[dict]:
        """/selectTrnsPurchaseSalesList: sales that suppliers filed with KRA
        to this PIN since last_request (yyyyMMddHHmmss): the purchases to
        confirm. Empty when there are none."""
        data = await self._call("selectTrnsPurchaseSalesList", {"lastReqDt": last_request}, allow_empty=True)
        return (data or {}).get("saleList") or []

    async def save_stock_io(self, body: dict) -> None:
        """/insertStockIO: one stock in/out (stock_io_body)."""
        await self._call("insertStockIO", body)

    async def save_stock_master(self, body: dict) -> None:
        """/saveStockMaster: an item's quantity left (stock_master_body)."""
        await self._call("saveStockMaster", body)

    async def save_sale(self, sale: dict) -> dict:
        """/saveTrnsSalesOsdc: reports a sale or credit note; the reply
        carries the receipt numbers and signature for the receipt."""
        return await self._call("saveTrnsSalesOsdc", sale) or {}
