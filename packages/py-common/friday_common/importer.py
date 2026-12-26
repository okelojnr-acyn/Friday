"""Importing existing records into an app (plan 2.4).

A source (a CSV file, or a table in the customer's old database read
through the kernel) is mapped in the browser to one of an app's import
targets, then sent here in batches. Each row carries the source's own id
(`external_id`); `(org_id, external_source, external_id)` is unique on
every target table, so running the same import again updates the rows it
made instead of duplicating them. Only the columns the person mapped are
written on update, so a re-import never blanks a column Friday filled in
since. Rows made by hand in Friday have no external_id and are never
touched.

A batch may carry a `batch_id` (Friday Host sends its import job's id).
The rows it *created* are listed in `import_batch_rows`, and
`DELETE /import/batches/{batch_id}` removes them again within 30 days,
except those used since (a product sold or counted, a customer
invoiced): those are kept and reported. Rows a batch only updated are
not listed and keep the new values.

    from friday_common.importer import ImportField, ImportTarget, import_router
    app.include_router(import_router([ImportTarget("supplier", "Suppliers", "suppliers", (...))]))
"""

import re
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .auth import Principal, require_role
from .db import get_org_session
from .phone import e164, org_dial_code

FieldKind = Literal["text", "email", "phone", "cents", "int", "decimal", "bool"]
MAX_ROWS = 500
MAX_TEXT = 500
UNDO_DAYS = 30


@dataclass(frozen=True)
class ImportField:
    name: str  # the column; a fixed identifier, never from a request
    label: str
    kind: FieldKind = "text"
    required: bool = False


class ImportRow(BaseModel):
    external_id: str = Field(min_length=1, max_length=200)
    values: dict[str, Any]


class ImportBatch(BaseModel):
    source: str = Field(min_length=1, max_length=64)
    rows: list[ImportRow] = Field(max_length=MAX_ROWS)
    # Rows this batch creates are recorded under it, for undo.
    batch_id: uuid.UUID | None = None
    # Preview only: run the same checks and counts, then roll back.
    dry_run: bool = False


# (session, principal, coerced values by field name) -> the columns to
# write; raising ValueError rejects the row with that message.
Resolve = Callable[[AsyncSession, Principal, dict[str, Any]], Awaitable[dict[str, Any]]]
# For a target that isn't one row per record (opening stock): writes the
# row itself, returns (the id of what it made, created?).
Write = Callable[[AsyncSession, Principal, ImportBatch, str, dict[str, Any]], Awaitable[tuple[uuid.UUID, bool]]]
# Undoes one created row: True when it's gone, False when kept (in use).
Undo = Callable[[AsyncSession, Principal, uuid.UUID], Awaitable[bool]]


@dataclass(frozen=True)
class ImportTarget:
    entity: str
    label: str
    table: str
    fields: tuple[ImportField, ...]
    # SQL, true when row `t` was used after it was imported (sold,
    # invoiced, paid): undo keeps it. A fixed string, never from a request.
    in_use: str = "false"
    resolve: Resolve | None = None
    write: Write | None = None
    undo: Undo | None = None

    def field(self, name: str) -> ImportField | None:
        return next((f for f in self.fields if f.name == name), None)


class RowError(BaseModel):
    external_id: str
    message: str


class ImportResult(BaseModel):
    inserted: int
    updated: int
    errors: list[RowError]


class KeptRow(BaseModel):
    entity: str
    external_id: str
    reason: str


class UndoResult(BaseModel):
    # Friday Host reads the counts; `removed` and `kept_rows` say which.
    deleted: int
    kept: int
    removed: dict[str, int]
    kept_rows: list[KeptRow]


_TRUE = {"true", "t", "yes", "y", "1", "on"}
_FALSE = {"false", "f", "no", "n", "0", "off", ""}


def coerce(f: ImportField, raw: Any, country: str = "254") -> Any:
    """One source value to the column's type; ValueError says why not.
    `country` is the calling code a local phone number is read in."""
    if raw is None:
        raw = ""
    if f.kind == "bool":
        if isinstance(raw, bool):
            return raw
        s = str(raw).strip().lower()
        if s in _TRUE:
            return True
        if s in _FALSE:
            return False
        raise ValueError(f"{f.label}: {raw!r} isn't yes or no")
    if f.kind in ("cents", "int", "decimal"):
        if isinstance(raw, bool):
            raise ValueError(f"{f.label}: {raw!r} isn't a number")
        s = str(raw).strip()
        if s == "":
            return Decimal(0) if f.kind == "decimal" else 0
        # "KSh 1,250.50", "$12", "1 250" -> 1250.50; a comma alone as the
        # decimal mark ("12,50") is read as a decimal.
        s = re.sub(r"[^\d,.\-]", "", s)
        if "," in s and "." not in s and re.fullmatch(r"-?\d+,\d{1,2}", s):
            s = s.replace(",", ".")
        s = s.replace(",", "")
        try:
            d = Decimal(s)
        except InvalidOperation:
            raise ValueError(f"{f.label}: {raw!r} isn't a number") from None
        if f.kind == "cents":
            return int((d * 100).to_integral_value())
        if f.kind == "decimal":
            return d
        if d != d.to_integral_value():
            raise ValueError(f"{f.label}: {raw!r} isn't a whole number")
        return int(d)
    s = str(raw).strip()
    if len(s) > MAX_TEXT:
        raise ValueError(f"{f.label}: longer than {MAX_TEXT} characters")
    if f.kind == "email":
        s = s.lower()
        if s and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", s):
            raise ValueError(f"{f.label}: {raw!r} isn't an email address")
    if f.kind == "phone" and s:
        phone = e164(s, country)
        if not phone:
            raise ValueError(f"{f.label}: {raw!r} isn't a phone number")
        s = phone
    if f.required and s == "":
        raise ValueError(f"{f.label} is empty")
    return s


def import_router(targets: list[ImportTarget]) -> APIRouter:
    by_entity = {t.entity: t for t in targets}
    router = APIRouter(prefix="/import", tags=["import"])

    @router.get("/targets")
    async def list_targets(principal: Principal = Depends(require_role("admin"))):
        return [
            {
                "entity": t.entity,
                "label": t.label,
                # Capability flag: Friday Host only sends dry_run when set,
                # so an older app never ignores it and writes.
                "dry_run": True,
                "fields": [
                    {"name": f.name, "label": f.label, "kind": f.kind, "required": f.required}
                    for f in t.fields
                ],
            }
            for t in targets
        ]

    async def upsert(session: AsyncSession, principal: Principal, target: ImportTarget, batch: ImportBatch, ext: str, cols: dict[str, Any]) -> tuple[uuid.UUID, bool]:
        # Column names come from the target's fields or its resolve hook,
        # never from the request.
        names = list(cols)
        insert_cols = ", ".join(["org_id", "external_source", "external_id", *names])
        params = ", ".join([":org_id", ":source", ":external_id", *(f":v_{c}" for c in names)])
        updates = ", ".join(f"{c} = EXCLUDED.{c}" for c in names) or "external_id = EXCLUDED.external_id"
        sql = text(
            f"INSERT INTO {target.table} ({insert_cols}) VALUES ({params}) "
            f"ON CONFLICT (org_id, external_source, external_id) DO UPDATE SET {updates} "
            "RETURNING id, (xmax = 0) AS inserted"
        )
        row = (
            await session.execute(
                sql,
                {"org_id": principal.org_id, "source": batch.source.strip(), "external_id": ext, **{f"v_{c}": v for c, v in cols.items()}},
            )
        ).one()
        return row.id, bool(row.inserted)

    @router.post("/{entity}", response_model=ImportResult)
    async def run_import(
        entity: str,
        batch: ImportBatch,
        principal: Principal = Depends(require_role("admin")),
        session: AsyncSession = Depends(get_org_session),
    ):
        if principal.via:
            raise HTTPException(403, "imports are run by a person, not an assistant")
        target = by_entity.get(entity)
        if target is None:
            raise HTTPException(404, f"nothing to import called {entity!r}")
        if not batch.rows:
            return ImportResult(inserted=0, updated=0, errors=[])

        # The mapped columns are the union of what the rows carry; every
        # name must be one of the target's fields (never interpolated
        # otherwise), and the required ones must be mapped.
        mapped: list[ImportField] = []
        for row in batch.rows:
            for name in row.values:
                f = target.field(name)
                if f is None:
                    raise HTTPException(400, f"{target.label} have no field {name!r}")
                if f not in mapped:
                    mapped.append(f)
        missing = [f.label for f in target.fields if f.required and f not in mapped]
        if missing:
            raise HTTPException(400, "map a column to " + ", ".join(missing))
        country = await org_dial_code(principal.org_id) if any(f.kind == "phone" for f in mapped) else "254"

        inserted = updated = 0
        errors: list[RowError] = []
        seen: set[str] = set()
        for row in batch.rows:
            ext = row.external_id.strip()
            if ext in seen:
                errors.append(RowError(external_id=ext, message="this id appears twice in the batch"))
                continue
            seen.add(ext)
            try:
                values = {f.name: coerce(f, row.values.get(f.name), country) for f in mapped}
                # A savepoint per row: a row the database refuses (a
                # duplicate email) is reported, the rest still go in.
                async with session.begin_nested():
                    if target.write is not None:
                        row_id, created = await target.write(session, principal, batch, ext, values)
                    else:
                        cols = await target.resolve(session, principal, values) if target.resolve else values
                        row_id, created = await upsert(session, principal, target, batch, ext, cols)
                    if created and batch.batch_id is not None:
                        await session.execute(
                            text(
                                "INSERT INTO import_batch_rows (org_id, batch_id, entity, row_id, external_id) "
                                "VALUES (:org, :batch, :entity, :row_id, :ext) ON CONFLICT DO NOTHING"
                            ),
                            {"org": principal.org_id, "batch": batch.batch_id, "entity": target.entity, "row_id": row_id, "ext": ext},
                        )
            except ValueError as exc:
                errors.append(RowError(external_id=ext, message=str(exc)))
                continue
            except IntegrityError as exc:
                detail = str(exc.orig).splitlines()[0] if exc.orig else "refused"
                errors.append(RowError(external_id=ext, message=f"couldn't be saved: {detail}"))
                continue
            if created:
                inserted += 1
            else:
                updated += 1
        if batch.dry_run:
            # Roll the whole preview back: counts and per-row errors are real
            # (same checks, same writes inside the transaction), nothing stays.
            await session.rollback()
        else:
            await session.commit()
        return ImportResult(inserted=inserted, updated=updated, errors=errors)

    @router.delete("/batches/{batch_id}", response_model=UndoResult)
    async def undo_batch(
        batch_id: uuid.UUID,
        principal: Principal = Depends(require_role("admin")),
        session: AsyncSession = Depends(get_org_session),
    ):
        """Removes what a batch created, newest kind first (opening stock
        before its products), keeping rows used since. Safe to repeat."""
        if principal.via:
            raise HTTPException(403, "imports are undone by a person, not an assistant")
        rows = (
            await session.execute(
                text("SELECT entity, row_id, external_id, created_at FROM import_batch_rows WHERE org_id = :org AND batch_id = :batch"),
                {"org": principal.org_id, "batch": batch_id},
            )
        ).all()
        if rows and min(r.created_at for r in rows) < datetime.now(UTC) - timedelta(days=UNDO_DAYS):
            raise HTTPException(409, f"this import is over {UNDO_DAYS} days old and can't be undone")
        removed: dict[str, int] = {}
        kept: list[KeptRow] = []
        for target in reversed(targets):
            for r in (r for r in rows if r.entity == target.entity):
                if target.undo is not None:
                    gone = await target.undo(session, principal, r.row_id)
                else:
                    gone = (
                        await session.execute(
                            text(f"DELETE FROM {target.table} t WHERE t.id = :id AND t.org_id = :org AND NOT ({target.in_use}) RETURNING t.id"),
                            {"id": r.row_id, "org": principal.org_id},
                        )
                    ).first() is not None or (
                        await session.execute(text(f"SELECT 1 FROM {target.table} WHERE id = :id"), {"id": r.row_id})
                    ).first() is None
                if not gone:
                    kept.append(KeptRow(entity=target.entity, external_id=r.external_id, reason="kept, in use"))
                    continue
                removed[target.entity] = removed.get(target.entity, 0) + 1
                await session.execute(
                    text("DELETE FROM import_batch_rows WHERE org_id = :org AND batch_id = :batch AND entity = :entity AND row_id = :id"),
                    {"org": principal.org_id, "batch": batch_id, "entity": target.entity, "id": r.row_id},
                )
        await session.commit()
        return UndoResult(deleted=sum(removed.values()), kept=len(kept), removed=removed, kept_rows=kept)

    return router
