import { StockByLocationPanel } from "../../apps/inventory/StockByLocationPanel";
import { CustomerStatementPanel } from "../../apps/invoicing/CustomerStatementPanel";
import { useState, type FormEvent } from "react";
import type { RecordRow, ResourceSpec } from "../../lib/types";
import { ApiError } from "../../lib/api";
import { createRecord, updateRecord } from "../../lib/resourceApi";
import { Modal } from "../Modal";
import { Button } from "../Button";
import { ActionStatus, toast } from "../feedback";
import { FieldWrap } from "../Field";
import { FieldInput } from "./FieldInput";
import { SmartButtons } from "./SmartButtons";
import { PayWithCardPanel } from "../../apps/invoicing/PayWithCardPanel";
import { DocumentActionsPanel } from "../../apps/invoicing/DocumentActionsPanel";
import { PrintDocumentBar } from "../../apps/invoicing/PrintDocumentBar";
import { CreatePurchaseOrderPanel } from "../../apps/inventory/CreatePurchaseOrderPanel";
import { AssignDriverPanel, SendForDeliveryPanel } from "../../apps/fleets/DeliveryPanels";
import { PayPurchaseOrderPanel } from "../../apps/inventory/PayPurchaseOrderPanel";
import { PayRequestPanel } from "../../apps/invoicing/PayRequestPanel";
import { SpentPanel } from "../../apps/projects/SpentPanel";
import { RequestToBuyPanel } from "../../apps/inventory/RequestToBuyPanel";
import { SupplierLinkPanel, SupplierStatusPanel } from "../../apps/inventory/SupplierPanels";
import { ClaimReviewPanel } from "../../apps/minions/ClaimReviewPanel";
import { AdvanceReviewPanel } from "../../apps/minions/AdvanceReviewPanel";
import { ClaimDecision } from "../../apps/minions/ClaimActions";
import { PayrollRunPanel } from "../../apps/minions/PayrollRunPanel";
import { PeriodPanel } from "../../apps/accounting/PeriodPanel";
import { amountInputToCents, centsToAmountInput, toDateInputValue, toDatetimeInputValue } from "./fieldFormat";
import { fromLocalDatetimeInput } from "../../lib/localTime";
import { HireHistoryPanel, meterLabel } from "../../apps/fleets/HireBoard";

interface FormViewProps {
  spec: ResourceSpec;
  app: string;
  schema: ResourceSpec[];
  record?: RecordRow;
  onClose: () => void;
  onSaved: (record: RecordRow) => void;
}

export function initialValues(spec: ResourceSpec, record?: RecordRow): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of spec.fields) {
    if (!field.formVisible) continue;
    const raw = record ? record[field.name] : undefined;
    switch (field.type) {
      case "currency":
        values[field.name] = raw === undefined ? "" : centsToAmountInput(raw);
        break;
      case "date":
        values[field.name] = toDateInputValue(raw);
        break;
      case "datetime":
        values[field.name] = toDatetimeInputValue(raw);
        break;
      case "boolean":
        values[field.name] = Boolean(raw);
        break;
      case "reference":
        values[field.name] = raw ?? null;
        break;
      default:
        values[field.name] = raw ?? "";
    }
  }
  return values;
}

export function toWireBody(spec: ResourceSpec, values: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const field of spec.fields) {
    if (!field.formVisible) continue;
    const v = values[field.name];
    if (field.type === "currency") {
      body[field.name] = amountInputToCents(String(v ?? "0"));
    } else if (field.type === "number") {
      body[field.name] = v === "" ? 0 : Number(v);
    } else if (field.type === "reference") {
      body[field.name] = v || null;
    } else if (field.type === "datetime") {
      // The input is local time without a zone; the server keeps UTC.
      body[field.name] = fromLocalDatetimeInput(String(v ?? ""));
    } else if (field.type === "date") {
      // An empty <input type="date"> is "" -- a bare empty string isn't a
      // valid value for an Optional[datetime] field server-side, so an
      // unset date must become null, not "".
      body[field.name] = v || null;
    } else {
      body[field.name] = v;
    }
  }
  return body;
}

export function FormView({ spec, app, schema, record, onClose, onSaved }: FormViewProps) {
  const [values, setValues] = useState<Record<string, unknown>>(() => initialValues(spec, record));
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isVehicle = app === "fleets" && spec.name === "vehicle";
  // A vehicle's kind sets its meter: engine hours for jetskis and boats,
  // and no meter or fuel at all for a bicycle.
  const fields = spec.fields
    .filter((f) => f.formVisible)
    .filter((f) => !(isVehicle && values.kind === "bicycle" && (f.name === "odometer" || f.name === "fuel_type")))
    .map((f) => (isVehicle && f.name === "odometer" ? { ...f, label: meterLabel(values.kind) ?? f.label } : f));
  const isEdit = Boolean(record);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const body = toWireBody(spec, values);
      const saved = isEdit
        ? await updateRecord(app, spec.name, record!.id, body)
        : await createRecord(app, spec.name, body);
      onSaved(saved);
      onClose();
      // The form (and its Save) is gone: say it worked where the person now looks.
      toast(isEdit ? `Saved ${spec.label.toLowerCase()}` : `Added ${spec.label.toLowerCase()}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title={isEdit ? spec.label : `New ${spec.label}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="form-grid">
        {isEdit ? <SmartButtons app={app} schema={schema} spec={spec} recordId={record!.id} /> : null}
        {error ? <div className="error-banner">{error}</div> : null}
        {fields.length === 0 ? (
          <div className="field-label">Nothing on this record is editable here.</div>
        ) : (
          fields.map((field) => (
            <FieldWrap key={field.name} label={field.label} required={field.required} hint={field.help}>
              <FieldInput
                field={field}
                value={values[field.name]}
                onChange={(v) => setValues((cur) => ({ ...cur, [field.name]: v }))}
              />
            </FieldWrap>
          ))
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {/* The banner above may be scrolled out of sight in a long form. */}
          <ActionStatus error={submitting ? null : error} />
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={submitting} disabled={fields.length === 0}>
            {submitting ? "Saving..." : "Save"}
          </Button>
        </div>
      </form>
      {isEdit && app === "invoicing" && (spec.name === "invoice" || spec.name === "quote") ? (
        <PrintDocumentBar record={record!} />
      ) : null}
      {isEdit && app === "invoicing" && (spec.name === "invoice" || spec.name === "quote") ? (
        <DocumentActionsPanel kind={spec.name} record={record!} onChanged={onSaved} />
      ) : null}
      {isEdit && app === "invoicing" && spec.name === "invoice" ? (
        <PayRequestPanel record={record!} onChanged={onSaved} />
      ) : null}
      {isEdit && app === "invoicing" && spec.name === "invoice" ? (
        <PayWithCardPanel
          invoiceId={record!.id}
          balanceCents={Number(record!.balance_cents ?? 0)}
          currency={String(record!.currency ?? "USD")}
        />
      ) : null}
      {isEdit && isVehicle ? <HireHistoryPanel vehicle={record!} /> : null}
      {isEdit && app === "fleets" && spec.name === "parcel" ? <AssignDriverPanel parcel={record!} onChanged={onSaved} /> : null}
      {isEdit && app === "invoicing" && spec.name === "invoice" ? <SendForDeliveryPanel invoice={record!} /> : null}
      {isEdit && app === "inventory" && spec.name === "product" ? <StockByLocationPanel productId={record!.id} /> : null}
      {isEdit && app === "invoicing" && spec.name === "customer" ? <CustomerStatementPanel customerId={record!.id} /> : null}
      {isEdit && app === "inventory" && spec.name === "product" ? (
        <CreatePurchaseOrderPanel
          productId={record!.id}
          onHandQty={Number(record!.on_hand_qty ?? 0)}
          reorderPoint={Number(record!.reorder_point ?? 0)}
        />
      ) : null}
      {isEdit && app === "inventory" && spec.name === "purchase_order" ? (
        <>
          <RequestToBuyPanel record={record!} onChanged={onSaved} />
          <SupplierStatusPanel record={record!} />
          <PayPurchaseOrderPanel record={record!} onChanged={onSaved} />
        </>
      ) : null}
      {isEdit && app === "inventory" && spec.name === "supplier" ? <SupplierLinkPanel record={record!} /> : null}
      {isEdit && app === "projects" && (spec.name === "project" || spec.name === "task") ? (
        <SpentPanel record={record!} kind={spec.name} />
      ) : null}
      {isEdit && app === "minions" && spec.name === "time_off" && record!.status === "submitted" ? (
        <div className="card card-padded" style={{ marginTop: 16 }}>
          {record!.waiting_on_name ? <p className="field-label">Waiting for {String(record!.waiting_on_name)}</p> : null}
          <ClaimDecision claim={record!} onDone={(c) => onSaved(c as unknown as RecordRow)} base="/api/minions/time_off" />
        </div>
      ) : null}
      {isEdit && app === "minions" && spec.name === "salary_advance" ? (
        <AdvanceReviewPanel record={record!} onChanged={onSaved} />
      ) : null}
      {isEdit && app === "minions" && spec.name === "expense_claim" ? (
        <ClaimReviewPanel record={record!} onChanged={onSaved} />
      ) : null}
      {isEdit && app === "minions" && spec.name === "payroll_run" ? (
        <PayrollRunPanel record={record!} onChanged={onSaved} />
      ) : null}
      {isEdit && app === "accounting" && spec.name === "fiscal_period" ? (
        <PeriodPanel record={record!} onChanged={onSaved} />
      ) : null}
    </Modal>
  );
}
