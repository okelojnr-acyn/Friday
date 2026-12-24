import uuid
from datetime import date, datetime

from pydantic import AwareDatetime, BaseModel, Field


class VehicleCreate(BaseModel):
    name: str = Field(min_length=1)
    location_id: uuid.UUID | None = None
    driver_email: str = ""
    kind: str = "car"
    plate_number: str = ""
    make: str = ""
    model: str = ""
    year: int | None = None
    vin: str = ""
    fuel_type: str = "gasoline"
    status: str = "active"
    odometer: int = 0
    assigned_driver_name: str = ""


class VehicleUpdate(BaseModel):
    name: str | None = None
    location_id: uuid.UUID | None = None
    driver_email: str | None = None
    kind: str | None = None
    plate_number: str | None = None
    make: str | None = None
    model: str | None = None
    year: int | None = None
    vin: str | None = None
    fuel_type: str | None = None
    status: str | None = None
    odometer: int | None = None
    assigned_driver_name: str | None = None


class VehicleOut(BaseModel):
    id: uuid.UUID
    location_id: uuid.UUID | None = None
    driver_email: str = ""
    org_id: uuid.UUID
    name: str
    kind: str
    plate_number: str
    make: str
    model: str
    year: int | None
    vin: str
    fuel_type: str
    status: str
    odometer: int
    assigned_driver_name: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class DriverCreate(BaseModel):
    name: str = Field(min_length=1)
    email: str = ""
    phone: str = ""
    license_number: str = ""
    license_expires_on: date | None = None
    status: str = "active"


class DriverOut(BaseModel):
    id: uuid.UUID
    org_id: uuid.UUID
    name: str
    email: str
    phone: str
    license_number: str
    license_expires_on: date | None
    status: str
    created_at: datetime

    model_config = {"from_attributes": True}


class MaintenanceLogCreate(BaseModel):
    vehicle_id: uuid.UUID
    service_date: date
    odometer: int = 0
    description: str = Field(min_length=1)
    cost_cents: int = 0
    vendor: str = ""


class MaintenanceLogOut(BaseModel):
    id: uuid.UUID
    org_id: uuid.UUID
    vehicle_id: uuid.UUID
    service_date: date
    odometer: int
    description: str
    cost_cents: int
    vendor: str

    model_config = {"from_attributes": True}


class FuelLogCreate(BaseModel):
    vehicle_id: uuid.UUID
    fill_date: date
    odometer: int = 0
    quantity: int = Field(gt=0)
    cost_cents: int = 0


class FuelLogOut(BaseModel):
    id: uuid.UUID
    org_id: uuid.UUID
    vehicle_id: uuid.UUID
    fill_date: date
    odometer: int
    quantity: int
    cost_cents: int

    model_config = {"from_attributes": True}


class ParcelCreate(BaseModel):
    tracking_code: str = Field(min_length=1, max_length=128)
    description: str = ""
    recipient_name: str = ""
    recipient_phone: str = ""
    destination: str = ""


class ParcelAssign(BaseModel):
    user_id: str = Field(min_length=1, max_length=64)
    email: str = Field(min_length=3, max_length=200)
    name: str = Field(default="", max_length=120)


class ParcelUpdate(BaseModel):
    description: str | None = None
    recipient_name: str | None = None
    recipient_phone: str | None = None
    destination: str | None = None
    # Proof of delivery without a photo: who received it.
    received_by: str | None = Field(default=None, max_length=120)


class ParcelOut(BaseModel):
    id: uuid.UUID
    tracking_code: str
    description: str
    recipient_name: str
    recipient_phone: str
    destination: str
    status: str
    holder_user_id: str
    holder_email: str
    location_id: uuid.UUID | None
    received_by: str = ""
    proof_sha: str = ""
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class ParcelEventOut(BaseModel):
    status: str
    by_email: str
    note: str
    at: datetime

    model_config = {"from_attributes": True}


class ParcelScan(BaseModel):
    """One scan: in (received here), out (out for delivery, with you),
    delivered, or returned."""

    code: str = Field(min_length=1, max_length=128)
    action: str = Field(pattern="^(in|out|delivered|returned)$")
    note: str = Field(default="", max_length=300)


class HireCreate(BaseModel):
    """Hire out now (no out_at, or one not in the future), or Book ahead."""

    vehicle_id: uuid.UUID
    customer_name: str = Field(min_length=1, max_length=200)
    customer_phone: str = Field(default="", max_length=40)
    crm_contact_id: uuid.UUID | None = None
    product_id: uuid.UUID | None = None
    out_at: AwareDatetime | None = None
    due_back_at: AwareDatetime
    deposit_cents: int = Field(default=0, ge=0)
    terms_accepted: bool = False
    sale_ref: str = Field(default="", max_length=128)
    note: str = Field(default="", max_length=500)
    # Confirming a website request: it's marked confirmed with this hire.
    request_id: uuid.UUID | None = None


class HireReturn(BaseModel):
    meter_back: int | None = Field(default=None, ge=0)
    deposit_returned: bool = False
    note: str = Field(default="", max_length=500)


class HireOut(BaseModel):
    id: uuid.UUID
    vehicle_id: uuid.UUID
    customer_name: str
    customer_phone: str
    crm_contact_id: uuid.UUID | None
    product_id: uuid.UUID | None
    out_at: datetime
    due_back_at: datetime
    returned_at: datetime | None
    deposit_cents: int
    deposit_returned: bool
    terms_accepted: bool
    status: str
    sale_ref: str
    meter_out: int
    meter_back: int | None
    note: str
    created_at: datetime

    model_config = {"from_attributes": True}


class HireRequestIn(BaseModel):
    """A hire booking asked for on the business's website."""

    kind: str
    package_id: uuid.UUID | None = None
    from_: AwareDatetime = Field(alias="from")
    to: AwareDatetime
    people: int | None = Field(default=None, ge=1, le=100)
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(default="", max_length=40)
    email: str = Field(default="", max_length=200, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")
    note: str = Field(default="", max_length=1000)
    terms_accepted: bool = False


class HireRequestOut(BaseModel):
    id: uuid.UUID
    number: str
    kind: str
    product_id: uuid.UUID | None
    from_at: datetime
    to_at: datetime
    people: int | None
    name: str
    phone: str
    email: str
    note: str
    status: str
    hire_id: uuid.UUID | None
    created_at: datetime

    model_config = {"from_attributes": True}
