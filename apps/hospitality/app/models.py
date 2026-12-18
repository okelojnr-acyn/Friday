import uuid
from datetime import date, datetime

from sqlalchemy import BigInteger, Boolean, Date, DateTime, ForeignKey, Integer, LargeBinary, String, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


STATIONS = ("kitchen", "bar", "none")
HOUSEKEEPING = ("clean", "dirty", "out_of_order")
# A booking that holds its room (a website request holds it until answered).
HOLDING = ("requested", "booked", "in_house")


def _id() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _org() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), nullable=False)


class DiningTable(Base):
    __tablename__ = "dining_tables"

    id: Mapped[uuid.UUID] = _id()
    org_id: Mapped[uuid.UUID] = _org()
    name: Mapped[str] = mapped_column(Text, nullable=False)
    area: Mapped[str] = mapped_column(Text, nullable=False, default="")
    seats: Mapped[int] = mapped_column(Integer, nullable=False, default=4)
    outlet: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class MenuItem(Base):
    __tablename__ = "menu_items"

    id: Mapped[uuid.UUID] = _id()
    org_id: Mapped[uuid.UUID] = _org()
    name: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(Text, nullable=False, default="")
    price_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    tax_code: Mapped[str] = mapped_column(Text, nullable=False, default="")
    station: Mapped[str] = mapped_column(String(8), nullable=False, default="kitchen")
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    available: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    listed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    recipe: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    outlet_prices: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    options: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Room(Base):
    __tablename__ = "rooms"

    id: Mapped[uuid.UUID] = _id()
    org_id: Mapped[uuid.UUID] = _org()
    name: Mapped[str] = mapped_column(Text, nullable=False)
    room_type: Mapped[str] = mapped_column(Text, nullable=False, default="")
    rate_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    sleeps: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    housekeeping: Mapped[str] = mapped_column(String(16), nullable=False, default="clean")
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    listed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Booking(Base):
    __tablename__ = "bookings"

    id: Mapped[uuid.UUID] = _id()
    org_id: Mapped[uuid.UUID] = _org()
    room_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("rooms.id"), nullable=False)
    guest_name: Mapped[str] = mapped_column(Text, nullable=False)
    phone: Mapped[str] = mapped_column(Text, nullable=False, default="")
    email: Mapped[str] = mapped_column(Text, nullable=False, default="")
    guests: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    check_in: Mapped[date] = mapped_column(Date, nullable=False)
    check_out: Mapped[date] = mapped_column(Date, nullable=False)
    rate_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="booked")
    source: Mapped[str] = mapped_column(String(8), nullable=False, default="desk")
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    invoice_number: Mapped[str] = mapped_column(Text, nullable=False, default="")
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deposit_paid_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    deposit_invoice: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Order(Base):
    __tablename__ = "orders"

    id: Mapped[uuid.UUID] = _id()
    org_id: Mapped[uuid.UUID] = _org()
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    table_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("dining_tables.id"), nullable=True)
    guests: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    label: Mapped[str] = mapped_column(Text, nullable=False, default="")
    outlet: Mapped[str] = mapped_column(Text, nullable=False, default="")
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="open")
    service_bp: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    booking_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("bookings.id"), nullable=True)
    invoice_number: Mapped[str] = mapped_column(Text, nullable=False, default="")
    void_reason: Mapped[str] = mapped_column(Text, nullable=False, default="")
    opened_by: Mapped[str] = mapped_column(Text, nullable=False, default="")
    opened_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Ordered on the website: "online" (Paystack) or "collection"; "" for staff orders.
    web_pay: Mapped[str] = mapped_column(Text, nullable=False, default="")
    web_token_hash: Mapped[str] = mapped_column(Text, nullable=False, default="")
    web_notice: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)


class OrderLine(Base):
    __tablename__ = "order_lines"

    id: Mapped[uuid.UUID] = _id()
    org_id: Mapped[uuid.UUID] = _org()
    order_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("orders.id", ondelete="CASCADE"), nullable=False
    )
    menu_item_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("menu_items.id"), nullable=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    price_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    tax_code: Mapped[str] = mapped_column(Text, nullable=False, default="")
    station: Mapped[str] = mapped_column(String(8), nullable=False, default="kitchen")
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    recipe: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    options: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ready_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    served_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    void_reason: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Photo(Base):
    """A dish's or a room's photo (owner_kind "dish" or "room")."""

    __tablename__ = "photos"

    owner_kind: Mapped[str] = mapped_column(String(4), primary_key=True)
    owner_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    n: Mapped[int] = mapped_column(Integer, primary_key=True)
    org_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    content_type: Mapped[str] = mapped_column(Text, nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    sha: Mapped[str] = mapped_column(Text, nullable=False)
