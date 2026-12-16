"""Money in and out that isn't a sale or a purchase order, the way Xero and
QuickBooks have it (docs/BOOKS-ROLES-AND-BUSINESSES.md section 1):

- spend: rent, power, a repair, paid from a money account;
- receive: money in that isn't a sale (a refund from a supplier, interest);
- transfer: between the business's own money accounts (banking the
  day's cash, loading M-Pesa from the bank);
- owner: the owner putting money in (capital) or taking it out (drawings);
- bills: a supplier's bill to pay later (owed in Accounts payable), and
  paying it, in part or in full.

A money account is any asset account where money sits: the starter ones
(cash, M-Pesa, card and bank, petty cash, the Flow wallet) and every bank
or M-Pesa account added in Banking. Each action is one balanced entry,
posted at once, or waiting for an owner when an admin's amount is over
the business's limit (as typed entries do). A closed fiscal period takes
no new entries.
"""

import uuid
from datetime import UTC, date, datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from friday_common import Principal, get_current_principal, get_org_session
from friday_common.access import Scope, require, spending_policy
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .accounts import ensure_default_accounts, get_account_by_code
from .models import Account, BankAccount, Bill, FiscalPeriod, JournalEntry, JournalLine

STARTER_MONEY = ("1010", "1020", "1030", "1040", "1050")
WRITE, READ = "books.write", "books.read"

money_router = APIRouter(prefix="/money", tags=["money"])
bills_router = APIRouter(prefix="/bills", tags=["bills"])
periods_router = APIRouter(prefix="/fiscal_periods", tags=["fiscal-periods"])


def _org(principal: Principal) -> uuid.UUID:
    return uuid.UUID(principal.org_id)


async def money_account_ids(session: AsyncSession, org: uuid.UUID) -> set[uuid.UUID]:
    starter = await session.execute(select(Account.id).where(Account.org_id == org, Account.code.in_(STARTER_MONEY)))
    banks = await session.execute(select(BankAccount.account_id).where(BankAccount.org_id == org))
    return set(starter.scalars()) | set(banks.scalars())


async def _money(session: AsyncSession, org: uuid.UUID, account_id: uuid.UUID, what: str) -> Account:
    if account_id not in await money_account_ids(session, org):
        raise HTTPException(422, f"{what} must be one of your money accounts (cash, M-Pesa, a bank)")
    return await session.get(Account, account_id)


async def _account(session: AsyncSession, org: uuid.UUID, account_id: uuid.UUID, types: tuple[str, ...], what: str) -> Account:
    a = await session.get(Account, account_id)
    if a is None or a.org_id != org or a.type not in types:
        raise HTTPException(422, f"{what} must be one of your {' or '.join(types)} accounts")
    return a


async def check_open(session: AsyncSession, org: uuid.UUID, day: date) -> None:
    """A closed period's books don't change: new entries go in an open one."""
    closed = await session.scalar(
        select(FiscalPeriod.name).where(
            FiscalPeriod.org_id == org, FiscalPeriod.status == "closed",
            FiscalPeriod.start_date <= day, FiscalPeriod.end_date >= day,
        ).limit(1)
    )
    if closed:
        raise HTTPException(409, f"{closed} is closed; date it in an open period, or reopen {closed} first")


async def _post(
    session: AsyncSession, principal: Principal, day: date, memo: str, source: str, ref: str,
    lines: list[tuple[Account, int, int, str]],
) -> JournalEntry:
    """One balanced entry, posted; an admin's over the owner's limit waits."""
    org = _org(principal)
    await check_open(session, org, day)
    debit, credit = sum(d for _, d, _, _ in lines), sum(c for _, _, c, _ in lines)
    if debit != credit or debit <= 0:
        raise HTTPException(422, "the amounts don't balance")
    # Owners never wait, so only an admin's entry asks the kernel for the limit.
    limit = 0 if principal.role == "owner" else int((await spending_policy(principal.org_id)).get("manual_entry_ask_above") or 0)
    status = "pending" if limit and debit > limit else "posted"
    now = datetime.now(UTC)
    entry = JournalEntry(
        org_id=org, number=f"JE-{now:%Y%m}-{uuid.uuid4().hex[:6].upper()}", entry_date=day, memo=memo.strip()[:300],
        source=source, source_ref=ref, status=status, created_at=now, updated_at=now,
    )
    session.add(entry)
    await session.flush()
    for account, d, c, text in lines:
        if d or c:
            session.add(JournalLine(org_id=org, journal_entry_id=entry.id, account_id=account.id, debit_cents=d, credit_cents=c, description=text))
    return entry


def _entry_out(e: JournalEntry) -> dict:
    return {"id": str(e.id), "number": e.number, "status": e.status, "entry_date": e.entry_date, "memo": e.memo}


# --- money accounts ---------------------------------------------------------


@money_router.get("/accounts")
async def list_money_accounts(
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """Where the money is: each money account and its balance (posted entries)."""
    org = _org(principal)
    await ensure_default_accounts(session, org)
    ids = await money_account_ids(session, org)
    banks = {b.account_id: b for b in (await session.execute(select(BankAccount).where(BankAccount.org_id == org))).scalars()}
    bal = dict(
        (
            await session.execute(
                select(JournalLine.account_id, func.coalesce(func.sum(JournalLine.debit_cents - JournalLine.credit_cents), 0))
                .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
                .where(JournalLine.org_id == org, JournalEntry.status == "posted", JournalLine.account_id.in_(ids))
                .group_by(JournalLine.account_id)
            )
        ).all()
    )
    accounts = (await session.execute(select(Account).where(Account.id.in_(ids)).order_by(Account.code))).scalars()
    return [
        {"account_id": str(a.id), "code": a.code, "name": banks[a.id].name if a.id in banks else a.name,
         "balance_cents": int(bal.get(a.id, 0)), "bank": a.id in banks}
        for a in accounts
    ]


class SpendIn(BaseModel):
    """Paid now, from a money account, for an expense (rent, power)."""

    entry_date: date
    paid_from: uuid.UUID
    expense_account_id: uuid.UUID
    amount_cents: int = Field(gt=0)
    # The VAT inside the amount, claimable back (a supplier's eTIMS invoice).
    vat_cents: int = Field(default=0, ge=0)
    payee: str = Field(default="", max_length=120)
    memo: str = Field(default="", max_length=300)


class ReceiveIn(BaseModel):
    entry_date: date
    paid_into: uuid.UUID
    account_id: uuid.UUID
    amount_cents: int = Field(gt=0)
    payer: str = Field(default="", max_length=120)
    memo: str = Field(default="", max_length=300)


class TransferIn(BaseModel):
    entry_date: date
    from_account: uuid.UUID
    to_account: uuid.UUID
    amount_cents: int = Field(gt=0)
    memo: str = Field(default="", max_length=300)


class OwnerIn(BaseModel):
    entry_date: date
    direction: str  # in (capital) or out (drawings)
    account_id: uuid.UUID
    amount_cents: int = Field(gt=0)
    memo: str = Field(default="", max_length=300)


@money_router.post("/spend", status_code=201)
async def spend(
    body: SpendIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    org = _org(principal)
    await ensure_default_accounts(session, org, commit=False)
    if body.vat_cents >= body.amount_cents:
        raise HTTPException(422, "the VAT is part of the amount, so it must be less than it")
    money = await _money(session, org, body.paid_from, "paid from")
    expense = await _account(session, org, body.expense_account_id, ("expense", "asset"), "what it was for")
    vat = await get_account_by_code(session, org, "1500")
    who = f" to {body.payee.strip()}" if body.payee.strip() else ""
    entry = await _post(session, principal, body.entry_date, body.memo or f"Paid {expense.name}{who}", "money", "spend", [
        (expense, body.amount_cents - body.vat_cents, 0, body.payee.strip() or expense.name),
        (vat, body.vat_cents, 0, "VAT on purchases"),
        (money, 0, body.amount_cents, f"Paid from {money.name}"),
    ])
    await session.commit()
    return _entry_out(entry)


@money_router.post("/receive", status_code=201)
async def receive(
    body: ReceiveIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Money in that isn't a sale: sales come from Invoicing and the till."""
    org = _org(principal)
    await ensure_default_accounts(session, org, commit=False)
    money = await _money(session, org, body.paid_into, "paid into")
    other = await _account(session, org, body.account_id, ("income", "liability", "asset"), "what it's for")
    if other.id == money.id:
        raise HTTPException(422, "pick what the money is for, not the account it went into")
    who = f" from {body.payer.strip()}" if body.payer.strip() else ""
    entry = await _post(session, principal, body.entry_date, body.memo or f"Received{who}", "money", "receive", [
        (money, body.amount_cents, 0, f"Into {money.name}"),
        (other, 0, body.amount_cents, body.payer.strip() or other.name),
    ])
    await session.commit()
    return _entry_out(entry)


@money_router.post("/transfer", status_code=201)
async def transfer(
    body: TransferIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    org = _org(principal)
    await ensure_default_accounts(session, org, commit=False)
    if body.from_account == body.to_account:
        raise HTTPException(422, "pick two different accounts")
    src = await _money(session, org, body.from_account, "from")
    dst = await _money(session, org, body.to_account, "to")
    entry = await _post(session, principal, body.entry_date, body.memo or f"Moved from {src.name} to {dst.name}", "money", "transfer", [
        (dst, body.amount_cents, 0, f"From {src.name}"),
        (src, 0, body.amount_cents, f"To {dst.name}"),
    ])
    await session.commit()
    return _entry_out(entry)


@money_router.post("/owner", status_code=201)
async def owner_money(
    body: OwnerIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """The owner's own money: put in (capital, 3000) or taken out (drawings, 3100)."""
    if body.direction not in ("in", "out"):
        raise HTTPException(422, "direction is in or out")
    org = _org(principal)
    await ensure_default_accounts(session, org, commit=False)
    money = await _money(session, org, body.account_id, "the account")
    if body.direction == "in":
        equity = await get_account_by_code(session, org, "3000")
        lines = [(money, body.amount_cents, 0, f"Into {money.name}"), (equity, 0, body.amount_cents, "Owner put money in")]
        memo = "Owner put money in"
    else:
        drawings = await get_account_by_code(session, org, "3100")
        lines = [(drawings, body.amount_cents, 0, "Owner took money out"), (money, 0, body.amount_cents, f"From {money.name}")]
        memo = "Owner took money out"
    entry = await _post(session, principal, body.entry_date, body.memo or memo, "money", "owner", lines)
    await session.commit()
    return _entry_out(entry)


# --- bills (what the business owes, other than stock orders) ----------------


class BillIn(BaseModel):
    supplier: str = Field(min_length=1, max_length=120)
    reference: str = Field(default="", max_length=60)
    bill_date: date
    due_date: date | None = None
    expense_account_id: uuid.UUID
    amount_cents: int = Field(gt=0)
    vat_cents: int = Field(default=0, ge=0)
    memo: str = Field(default="", max_length=300)


class PayBillIn(BaseModel):
    paid_on: date
    paid_from: uuid.UUID
    amount_cents: int | None = Field(default=None, gt=0)


def _bill_out(b: Bill) -> dict:
    return {
        "id": str(b.id), "supplier": b.supplier, "reference": b.reference, "bill_date": b.bill_date, "due_date": b.due_date,
        "amount_cents": b.amount_cents, "vat_cents": b.vat_cents, "paid_cents": b.paid_cents,
        "owed_cents": b.amount_cents - b.paid_cents, "status": "paid" if b.paid_cents >= b.amount_cents else "owed",
        "memo": b.memo, "expense_account_id": str(b.expense_account_id),
    }


@bills_router.get("")
async def list_bills(
    owed: bool = Query(False, description="Only bills not paid in full"),
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(READ)),
    session: AsyncSession = Depends(get_org_session),
):
    """What the business owes suppliers, oldest due first."""
    q = select(Bill).where(Bill.org_id == _org(principal))
    if owed:
        q = q.where(Bill.paid_cents < Bill.amount_cents)
    rows = await session.execute(q.order_by(Bill.due_date.asc().nulls_last(), Bill.bill_date))
    return [_bill_out(b) for b in rows.scalars()]


@bills_router.post("", status_code=201)
async def add_bill(
    body: BillIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """A supplier's bill to pay later: the expense now, owed in Accounts payable."""
    org = _org(principal)
    await ensure_default_accounts(session, org, commit=False)
    if body.vat_cents >= body.amount_cents:
        raise HTTPException(422, "the VAT is part of the amount, so it must be less than it")
    if body.due_date and body.due_date < body.bill_date:
        raise HTTPException(422, "the bill can't be due before its date")
    expense = await _account(session, org, body.expense_account_id, ("expense", "asset"), "what it was for")
    vat, payable = await get_account_by_code(session, org, "1500"), await get_account_by_code(session, org, "2000")
    bill = Bill(
        org_id=org, supplier=body.supplier.strip(), reference=body.reference.strip(), bill_date=body.bill_date,
        due_date=body.due_date, expense_account_id=expense.id, amount_cents=body.amount_cents, vat_cents=body.vat_cents,
        paid_cents=0, memo=body.memo.strip(), created_at=datetime.now(UTC),
    )
    session.add(bill)
    await session.flush()
    ref = f" {bill.reference}" if bill.reference else ""
    await _post(session, principal, body.bill_date, body.memo or f"Bill{ref} from {bill.supplier}", "bill", str(bill.id), [
        (expense, body.amount_cents - body.vat_cents, 0, bill.supplier),
        (vat, body.vat_cents, 0, "VAT on purchases"),
        (payable, 0, body.amount_cents, f"Owed to {bill.supplier}"),
    ])
    await session.commit()
    return _bill_out(bill)


@bills_router.post("/{bill_id}/pay")
async def pay_bill(
    bill_id: uuid.UUID,
    body: PayBillIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Pays what's owed (or part of it) from a money account."""
    org = _org(principal)
    bill = await session.get(Bill, bill_id, with_for_update=True)
    if bill is None or bill.org_id != org:
        raise HTTPException(404, "bill not found")
    owed = bill.amount_cents - bill.paid_cents
    if owed <= 0:
        raise HTTPException(409, "this bill is paid")
    amount = body.amount_cents or owed
    if amount > owed:
        raise HTTPException(422, f"only {owed / 100:,.2f} is owed on this bill")
    money = await _money(session, org, body.paid_from, "paid from")
    payable = await get_account_by_code(session, org, "2000")
    await _post(session, principal, body.paid_on, f"Paid {bill.supplier}" + (f" ({bill.reference})" if bill.reference else ""), "bill",
                str(bill.id), [(payable, amount, 0, f"Paid {bill.supplier}"), (money, 0, amount, f"From {money.name}")])
    bill.paid_cents += amount
    await session.commit()
    return _bill_out(bill)


# --- closing a period -----------------------------------------------------------


class PeriodStatusIn(BaseModel):
    status: str


@periods_router.patch("/{period_id}/status")
async def set_period_status(
    period_id: uuid.UUID,
    body: PeriodStatusIn,
    principal: Principal = Depends(get_current_principal),
    _scope: Scope = Depends(require(WRITE)),
    session: AsyncSession = Depends(get_org_session),
):
    """Close a period (its books stop changing) or reopen it: owners only reopen."""
    if body.status not in ("open", "closed"):
        raise HTTPException(422, "status is open or closed")
    period = await session.get(FiscalPeriod, period_id)
    if period is None or period.org_id != _org(principal):
        raise HTTPException(404, "period not found")
    if body.status == "open" and period.status == "closed" and principal.role != "owner":
        raise HTTPException(403, "only an owner reopens a closed period")
    period.status = body.status
    await session.commit()
    return {"id": str(period.id), "name": period.name, "status": period.status}
