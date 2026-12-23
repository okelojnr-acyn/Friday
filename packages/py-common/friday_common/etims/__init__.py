"""KRA eTIMS: codes, the OSCU client and payload builders. See
docs/ETIMS.md for how filing works today (by hand) and what the
automated path needs before it goes live."""

from .client import EtimsConfig, EtimsError, OscuClient
from .digitax import DigitaxClient, DigitaxError
from .payload import (
    PurchaseDocument,
    SaleDocument,
    SaleLine,
    StockMovement,
    branch_customer_body,
    branch_insurance_body,
    branch_user_body,
    import_item_body,
    item_body,
    item_code,
    purchase_body,
    sale_body,
    stock_io_body,
    stock_master_body,
)
from .pin import is_kra_pin, normalize_pin

__all__ = [
    "DigitaxClient",
    "DigitaxError",
    "EtimsConfig",
    "EtimsError",
    "OscuClient",
    "PurchaseDocument",
    "SaleDocument",
    "SaleLine",
    "StockMovement",
    "branch_customer_body",
    "branch_insurance_body",
    "branch_user_body",
    "import_item_body",
    "is_kra_pin",
    "item_body",
    "item_code",
    "normalize_pin",
    "purchase_body",
    "sale_body",
    "stock_io_body",
    "stock_master_body",
]
