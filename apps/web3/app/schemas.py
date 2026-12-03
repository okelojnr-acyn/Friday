import uuid
from datetime import datetime

from typing import Literal

from pydantic import BaseModel, Field

# What a payout was for: accounting books it to the matching account
# (supplier 2000, wages 6000, staff 2150, owner 3000, expense 6900).
PayoutCategory = Literal["supplier", "wages", "staff", "owner", "expense"]
# What money that arrived on its own was: sale 4000, debt 1200, owner 3000, donation 4900.
DepositCategory = Literal["sale", "debt", "owner", "donation"]


class WalletOut(BaseModel):
    id: uuid.UUID
    org_id: uuid.UUID
    provider: str
    network: str
    address: str
    currency: str
    balance: str
    updated_at: datetime

    model_config = {"from_attributes": True}


class PayoutRequest(BaseModel):
    to_address: str = Field(min_length=1)
    currency: str = Field(min_length=1)
    amount: str = Field(min_length=1)
    network: str = Field(min_length=1)
    reason: str = ""
    category: PayoutCategory = "expense"


class CreditTransferSubmit(BaseModel):
    """A pacs.008-shaped message, passed through to the provider as-is --
    see AcynWalletProvider.submit_credit_transfer and the Acyn Wallet
    README's field reference (GrpHdr, CdtTrfTxInf, ...)."""

    message: dict


class TransactionOut(BaseModel):
    id: uuid.UUID
    org_id: uuid.UUID
    kind: str
    external_id: str
    status: str
    amount: str
    currency: str
    network: str
    to_address: str
    reason: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class BulkPayoutRow(BaseModel):
    to_address: str = Field(min_length=1, max_length=128)
    amount: str = Field(min_length=1, max_length=20)
    reason: str = Field(default="", max_length=140)


class BulkPayoutRequest(BaseModel):
    """Pay many at once (suppliers, staff): one network and coin, up to 50 rows."""

    network: str = Field(min_length=1)
    currency: str = Field(min_length=1)
    category: PayoutCategory = "expense"
    rows: list[BulkPayoutRow] = Field(min_length=1, max_length=50)


class PaymentRequestIn(BaseModel):
    network: str = Field(min_length=1)
    currency: str = Field(default="USDC", min_length=1)
    amount: str = Field(min_length=1, max_length=20)
    description: str = Field(default="", max_length=200)


class BookDeposit(BaseModel):
    """Say what money that arrived on its own was, so the books take it."""

    tx_id: str = Field(min_length=1, max_length=80)
    network: str = Field(min_length=1)
    category: DepositCategory
