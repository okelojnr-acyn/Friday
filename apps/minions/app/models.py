import uuid
from datetime import date, datetime

from sqlalchemy import BigInteger, Boolean, Date, DateTime, ForeignKey, Integer, LargeBinary, SmallInteger, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


EMPLOYEE_STATUSES = ("active", "inactive")
PAY_FREQUENCIES = ("weekly", "biweekly", "monthly")
EXPENSE_CLAIM_STATUSES = ("submitted", "approved", "rejected", "paid", "withdrawn", "processing")
PAYROLL_RUN_STATUSES = ("draft", "approved", "paying", "paid")
PAYOUT_METHODS = ("crypto", "fiat")
PAYROLL_LINE_STATUSES = ("pending", "blocked", "sent", "confirmed", "failed")


class Employee(Base):
    """One row per member who's set up as an employee for payroll/expense
    purposes -- not every org member needs one (an owner who never draws
    a salary through Friday has no reason to appear here). wallet_address/
    wallet_network are self-set by the employee via GET/PUT /me/wallet,
    never admin-entered -- see main.py's doc comment on that endpoint for
    why (Acyn Wallet's Partner API has no email/phone lookup; payouts go
    to a raw address the employee has to supply themselves)."""

    __tablename__ = "employees"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    # core.users.id -- by-id-only, no FK across schemas (see
    # ARCHITECTURE.md's "Data ownership"). The kernel has no org-member
    # directory endpoint for an admin to pick a user_id from, so this
    # starts empty at creation (admin only knows the person's email) and
    # gets backfilled the first time that person touches a self-service
    # endpoint (/me/wallet, expense claims) -- see main.py's
    # _resolve_my_employee for the claim-by-email logic.
    user_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    name: Mapped[str] = mapped_column(Text, nullable=False)
    email: Mapped[str] = mapped_column(Text, nullable=False)
    department: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Brought in by imports (0021); phone in E.164.
    phone: Mapped[str] = mapped_column(Text, nullable=False, default="")
    job_title: Mapped[str] = mapped_column(Text, nullable=False, default="")
    pay_rate_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    pay_frequency: Mapped[str] = mapped_column(String(16), nullable=False, default="monthly")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    wallet_address: Mapped[str] = mapped_column(Text, nullable=False, default="")
    wallet_network: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # For the monthly returns (0011): KRA, NSSF, SHA.
    kra_pin: Mapped[str] = mapped_column(Text, nullable=False, default="")
    national_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    nssf_number: Mapped[str] = mapped_column(Text, nullable=False, default="")
    sha_number: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Monthly sales target (0015); 0 = none.
    sales_target_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    # Fiat payouts through Paystack (0020): "mpesa" or "bank", the M-Pesa
    # number or account number, the bank's Paystack code; the recipient
    # made from them and the details it was made for.
    payout_kind: Mapped[str] = mapped_column(Text, nullable=False, default="")
    payout_number: Mapped[str] = mapped_column(Text, nullable=False, default="")
    payout_bank_code: Mapped[str] = mapped_column(Text, nullable=False, default="")
    paystack_recipient_code: Mapped[str] = mapped_column(Text, nullable=False, default="")
    paystack_recipient_for: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ExpenseClaim(Base):
    __tablename__ = "expense_claims"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    employee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("employees.id", ondelete="CASCADE"), nullable=False
    )
    description: Mapped[str] = mapped_column(Text, nullable=False)
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="submitted")
    receipt_url: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # True: the person paid and wants it back; False: the business paid.
    reimburse: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # sha of the receipt photo ("" for none); changes when the photo does.
    receipt_sha: Mapped[str] = mapped_column(Text, nullable=False, default="")
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Who a waiting claim waits on ("" = the owners and admins), 0007.
    waiting_on_user_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    waiting_on_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decision_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decided_by_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # mpesa | bank | cash | crypto, and its code (an M-Pesa code, a bank ref).
    paid_method: Mapped[str] = mapped_column(Text, nullable=False, default="")
    paid_reference: Mapped[str] = mapped_column(Text, nullable=False, default="")
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # What it was for (0016): daily running, or a task, project, vehicle,
    # trip or meeting (its id and name as picked); a category; which money
    # paid it (own = pay back; petty_cash or business = confirmed, not
    # paid back); a reason standing in for the receipt; the eTIMS number.
    for_kind: Mapped[str] = mapped_column(Text, nullable=False, default="daily")
    for_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    for_label: Mapped[str] = mapped_column(Text, nullable=False, default="")
    category: Mapped[str] = mapped_column(Text, nullable=False, default="other")
    paid_from: Mapped[str] = mapped_column(Text, nullable=False, default="own")
    no_receipt_reason: Mapped[str] = mapped_column(Text, nullable=False, default="")
    etims_invoice_no: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Asked first (0017): the request it was asked under, or why it wasn't
    # (an emergency); a note when it's over its approval by more than the
    # policy's tolerance.
    request_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("spend_requests.id", ondelete="SET NULL"), nullable=True
    )
    emergency_reason: Mapped[str] = mapped_column(Text, nullable=False, default="")
    flag: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Charged on to a customer (0019), and the invoice it went on.
    billable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    customer_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    customer_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    billed_invoice_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Which petty cash float paid it (0018).
    float_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("petty_floats.id", ondelete="SET NULL"), nullable=True
    )
    # Paid through Paystack (0020): the try it's on and why the last failed.
    payout_attempt: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    payout_error: Mapped[str] = mapped_column(Text, nullable=False, default="")


class ClaimReceipt(Base):
    __tablename__ = "claim_receipts"

    claim_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("expense_claims.id", ondelete="CASCADE"), primary_key=True
    )
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    content_type: Mapped[str] = mapped_column(Text, nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class PayrollRun(Base):
    __tablename__ = "payroll_runs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    period_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    period_end: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    payout_method: Mapped[str] = mapped_column(String(16), nullable=False, default="crypto")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="draft")
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="USD")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    lines: Mapped[list["PayrollLine"]] = relationship(
        back_populates="payroll_run", cascade="all, delete-orphan", lazy="selectin"
    )

    @property
    def total_amount_cents(self) -> int:
        return sum(l.gross_amount_cents for l in self.lines)


class PayrollLine(Base):
    """to_address/network are snapshotted from the employee's wallet at
    run-creation time, not live-referenced -- same reasoning Invoicing
    snapshots a price onto InvoiceLine rather than re-reading a Customer
    field that might change later. An employee changing their wallet
    address after a run is created shouldn't retroactively redirect an
    already-queued payout."""

    __tablename__ = "payroll_lines"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    payroll_run_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payroll_runs.id", ondelete="CASCADE"), nullable=False
    )
    employee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("employees.id", ondelete="RESTRICT"), nullable=False
    )
    employee_name: Mapped[str] = mapped_column(Text, nullable=False)
    gross_amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # The payslip (0009): what came off the gross, and the employer's share.
    nssf_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    shif_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    levy_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    paye_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    net_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    employer_nssf_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    employer_levy_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    # Taken back towards a salary advance (0010).
    advance_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    advance_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    # Unpaid leave in the period (0013): the days, and what came off the pay.
    unpaid_days: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unpaid_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)

    @property
    def paid_cents(self) -> int:
        """What reaches the person: the net, or the gross on lines from
        before payslips (they have no deductions at all)."""
        worked_out = self.net_cents or self.paye_cents or self.nssf_cents or self.advance_cents
        return self.net_cents if worked_out else self.gross_amount_cents
    to_address: Mapped[str] = mapped_column(Text, nullable=False, default="")
    network: Mapped[str] = mapped_column(Text, nullable=False, default="")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    external_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Paid through Paystack (0020): external_id is the transfer reference;
    # the try it's on and why the last failed.
    payout_attempt: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    payout_error: Mapped[str] = mapped_column(Text, nullable=False, default="")

    payroll_run: Mapped["PayrollRun"] = relationship(back_populates="lines")


class EmployeeSale(Base):
    """One row per POS sale attributed to an employee -- populated by the
    /internal/webhooks/pos-sale subscriber (see main.py), never written
    directly. employee_name is snapshotted at write time, same reasoning
    as PayrollLine.employee_name: this is a historical record, not a live
    view, so a later name change on Employee shouldn't rewrite it."""

    __tablename__ = "employee_sales"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    employee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("employees.id", ondelete="CASCADE"), nullable=False
    )
    employee_name: Mapped[str] = mapped_column(Text, nullable=False)
    invoice_number: Mapped[str] = mapped_column(Text, nullable=False)
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


MEETING_SYNC_STATUSES = ("pending", "synced", "error")


class Meeting(Base):
    """A scheduled meeting, synced to the org's connected Google Calendar
    (friday_common.integrations.GoogleCalendarProvider) the moment it's
    created or rescheduled. A resource of its own, not a Projects Task
    with calendar fields bolted on: a Task is one due date + one
    assignee shaped for kanban work-tracking, while a meeting is a time
    *range* with potentially several attendees -- different enough
    shapes that forcing one into the other would warp Task for every
    other caller of it.

    sync_status/sync_error are deliberately visible, not swallowed: an
    org that hasn't connected Google Calendar yet (or whose token
    expired) can still schedule a meeting -- it just stays 'pending'/
    'error' with a reason shown, the same "don't block the record on an
    optional integration" posture as ExpenseClaim's own payout step."""

    __tablename__ = "meetings"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # Comma-separated -- same free-text-email convention as
    # projects.tasks.assignee_email, just more than one of them. No
    # separate attendees table for a v1 with no per-attendee RSVP state
    # to track yet.
    attendee_emails: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_by_email: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Who organised it (0008); "" on meetings from before.
    created_by_user_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_by_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    calendar_event_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    calendar_link: Mapped[str] = mapped_column(Text, nullable=False, default="")
    sync_status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    sync_error: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


MEETING_RESPONSES = ("invited", "accepted", "declined")


class MeetingAttendee(Base):
    """A member of the business invited to a meeting, and their answer."""

    __tablename__ = "meeting_attendees"

    meeting_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("meetings.id", ondelete="CASCADE"), primary_key=True
    )
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    user_id: Mapped[str] = mapped_column(Text, primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    email: Mapped[str] = mapped_column(Text, nullable=False, default="")
    response: Mapped[str] = mapped_column(String(16), nullable=False, default="invited")


ADVANCE_STATUSES = ("submitted", "approved", "rejected", "paid", "recovered", "withdrawn")


class SalaryAdvance(Base):
    """Part of next pay, early (HR plan phase 2). Decided like a claim,
    paid like one, then taken back from the next `months` payslips."""

    __tablename__ = "salary_advances"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    employee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("employees.id", ondelete="CASCADE"), nullable=False
    )
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="KES")
    months: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="submitted")
    waiting_on_user_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    waiting_on_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decision_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decided_by_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    paid_method: Mapped[str] = mapped_column(Text, nullable=False, default="")
    paid_reference: Mapped[str] = mapped_column(Text, nullable=False, default="")
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    recovered_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    @property
    def remaining_cents(self) -> int:
        return max(0, self.amount_cents - self.recovered_cents) if self.status == "paid" else 0


TIME_OFF_KINDS = ("annual", "sick", "unpaid")
TIME_OFF_STATUSES = ("submitted", "approved", "rejected", "withdrawn")


class TimeOff(Base):
    """Days away (HR plan phase 3), decided like a claim."""

    __tablename__ = "time_off"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    employee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("employees.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    starts_on: Mapped[date] = mapped_column(Date, nullable=False)
    ends_on: Mapped[date] = mapped_column(Date, nullable=False)
    # Working days (Monday to Friday) it covers.
    days: Mapped[int] = mapped_column(Integer, nullable=False)
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # The summary approvers are told ("Annual leave, 1-3 Dec, 3 days").
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="submitted")
    waiting_on_user_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    waiting_on_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decision_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decided_by_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    # The approval routing and limits work on an amount: time off has none.
    amount_cents = 0
    currency = ""



class ApprovalCover(Base):
    """Who decides for an approver while they're away (HR plan phase 3)."""

    __tablename__ = "approval_cover"

    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    user_id: Mapped[str] = mapped_column(Text, primary_key=True)
    delegate_user_id: Mapped[str] = mapped_column(Text, nullable=False)
    delegate_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    delegate_role: Mapped[str] = mapped_column(Text, nullable=False, default="")
    starts_on: Mapped[date] = mapped_column(Date, nullable=False)
    ends_on: Mapped[date] = mapped_column(Date, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Announcement(Base):
    """A message to everyone, a location or a team (HR plan 8.2)."""

    __tablename__ = "announcements"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False, default="")
    audience: Mapped[str] = mapped_column(String(16), nullable=False)
    location_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    author_user_id: Mapped[str] = mapped_column(Text, nullable=False)
    author_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AnnouncementRecipient(Base):
    """Who an announcement went to, and when they read it."""

    __tablename__ = "announcement_recipients"

    announcement_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("announcements.id", ondelete="CASCADE"), primary_key=True
    )
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    user_id: Mapped[str] = mapped_column(Text, primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class SpendRequest(Base):
    """Asking first (spending plan part B): a spend, or a trip with an
    optional cash advance. Decided like a claim; its claims carry it; a
    trip is closed by settling its advance against them."""

    __tablename__ = "spend_requests"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    employee_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("employees.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(Text, nullable=False, default="spend")
    description: Mapped[str] = mapped_column(Text, nullable=False)
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="KES")
    for_kind: Mapped[str] = mapped_column(Text, nullable=False, default="daily")
    for_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    for_label: Mapped[str] = mapped_column(Text, nullable=False, default="")
    category: Mapped[str] = mapped_column(Text, nullable=False, default="other")
    destination: Mapped[str] = mapped_column(Text, nullable=False, default="")
    starts_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    ends_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    advance_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="submitted")
    waiting_on_user_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    waiting_on_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decision_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decided_by_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    advance_method: Mapped[str] = mapped_column(Text, nullable=False, default="")
    advance_reference: Mapped[str] = mapped_column(Text, nullable=False, default="")
    advance_paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    spent_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    settle_method: Mapped[str] = mapped_column(Text, nullable=False, default="")
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class PettyFloat(Base):
    """Petty cash (spending plan part C): a fixed float at a location, one
    holder. What they should hold is the sum of its moves."""

    __tablename__ = "petty_floats"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    location_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    holder_user_id: Mapped[str] = mapped_column(Text, nullable=False)
    holder_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    float_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="KES")
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class PettyMove(Base):
    """Money into or out of a float: a top-up (in), a slip (out), or what
    a count found over (in) or short (out)."""

    __tablename__ = "petty_moves"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    float_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("petty_floats.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    claim_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    method: Mapped[str] = mapped_column(Text, nullable=False, default="")
    reference: Mapped[str] = mapped_column(Text, nullable=False, default="")
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    by_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
