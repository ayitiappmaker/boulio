// Supplier lookup and recovery decisions for manual DT One fulfillment.
// This module does not read credentials, call DT One, or create payments.

export const DTONE_TRANSACTION_NOT_FOUND_CODE = 1008004;
export const DTONE_EXTERNAL_ID_ALREADY_USED_CODE = 1007001;
export const DTONE_EXTERNAL_ID_MAX_LENGTH = 40;

export type SupplierLookup =
  | { kind: "not_accepted"; reason: "empty_list" | "transaction_not_found" }
  | {
      kind: "transaction";
      disposition: "delivered" | "in_progress" | "rejected" | "reversed" | "unknown";
      externalId: string;
      transactionId: string | null;
      statusSummary: string;
    }
  | { kind: "ambiguous"; reason: string };

export type SupplierRetryDecision =
  | { retry: false; reason: string }
  | { retry: true; reference: "keep" | "replace" };

export function canonicalExternalId(orderId: string) {
  return `bt_${orderId.replace(/-/g, "")}`;
}

export function nextRejectedSupplierReference(orderId: string, currentReference: string) {
  const canonical = canonicalExternalId(orderId).toLowerCase();
  const current = currentReference.trim();
  const plain = current.match(/^bt_([0-9a-f]{32})$/i);
  const versioned = current.match(/^bt_([0-9a-f]{32})r([1-9][0-9]{0,3})$/i);
  const stem = (plain?.[1] ?? versioned?.[1] ?? "").toLowerCase();
  if (!stem || `bt_${stem}` !== canonical) {
    return null;
  }

  const nextNumber = versioned ? Number(versioned[2]) + 1 : 2;
  if (!Number.isSafeInteger(nextNumber) || nextNumber > 9999) {
    return null;
  }

  const next = `bt_${stem}r${nextNumber}`;
  return next.length <= DTONE_EXTERNAL_ID_MAX_LENGTH ? next : null;
}

export function dtOneErrorCodes(body: unknown) {
  if (!isRecord(body) || !Array.isArray(body.errors)) {
    return [];
  }

  const codes: number[] = [];
  for (const error of body.errors) {
    if (!isRecord(error)) {
      continue;
    }
    const code = error.code;
    if (typeof code === "number" && Number.isInteger(code)) {
      codes.push(code);
    } else if (typeof code === "string" && /^[0-9]+$/.test(code.trim())) {
      codes.push(Number(code.trim()));
    }
  }
  return codes;
}

export function hasDtOneErrorCode(body: unknown, code: number) {
  return dtOneErrorCodes(body).includes(code);
}

export function interpretSupplierLookup(input: {
  httpStatus: number;
  body: unknown;
  totalCount: number | null;
  totalHeaderInvalid?: boolean;
  externalId: string;
}): SupplierLookup {
  const externalId = input.externalId.trim();
  if (!externalId) {
    return { kind: "ambiguous", reason: "missing_external_id" };
  }

  if (input.httpStatus === 404) {
    const codes = dtOneErrorCodes(input.body);
    if (codes.length > 0 && codes.every((code) => code === DTONE_TRANSACTION_NOT_FOUND_CODE)) {
      return { kind: "not_accepted", reason: "transaction_not_found" };
    }
    return { kind: "ambiguous", reason: "lookup_not_found_unverified" };
  }

  if (input.httpStatus !== 200) {
    return { kind: "ambiguous", reason: `lookup_http_${input.httpStatus}` };
  }

  if (input.totalHeaderInvalid) {
    return { kind: "ambiguous", reason: "lookup_total_unreadable" };
  }

  const records = transactionRecords(input.body);
  if (records.kind === "empty") {
    if (input.totalCount !== null && input.totalCount !== 0) {
      return { kind: "ambiguous", reason: "lookup_total_disagrees" };
    }
    return { kind: "not_accepted", reason: "empty_list" };
  }

  if (records.kind === "invalid") {
    return { kind: "ambiguous", reason: "lookup_body_invalid" };
  }

  const matches = records.records.filter((record) => textAt(record, ["external_id"]) === externalId);
  if (matches.length !== 1) {
    return { kind: "ambiguous", reason: matches.length === 0 ? "lookup_external_id_mismatch" : "lookup_multiple_matches" };
  }

  const transaction = matches[0];
  const disposition = classifyTransactionDisposition(transaction);
  return {
    kind: "transaction",
    disposition,
    externalId,
    transactionId: textAt(transaction, ["id"]) ?? textAt(transaction, ["transaction_id"]),
    statusSummary: statusSummary(transaction),
  };
}

export function supplierRetryDecision(lookup: SupplierLookup): SupplierRetryDecision {
  if (lookup.kind === "not_accepted") {
    return { retry: true, reference: "keep" };
  }

  if (lookup.kind === "transaction" && lookup.disposition === "rejected") {
    return { retry: true, reference: "replace" };
  }

  if (lookup.kind === "transaction") {
    return { retry: false, reason: `supplier_${lookup.disposition}` };
  }

  return { retry: false, reason: lookup.reason };
}

export function reconciliationUpdate(lookup: SupplierLookup):
  | { update: false }
  | {
      update: true;
      supplierStatus: "successful" | "pending" | "failed";
      orderStatus: "completed" | "processing" | "failed";
    } {
  if (lookup.kind !== "transaction") {
    return { update: false };
  }

  if (lookup.disposition === "delivered") {
    return { update: true, supplierStatus: "successful", orderStatus: "completed" };
  }

  if (lookup.disposition === "in_progress") {
    return { update: true, supplierStatus: "pending", orderStatus: "processing" };
  }

  if (lookup.disposition === "rejected" || lookup.disposition === "reversed") {
    return { update: true, supplierStatus: "failed", orderStatus: "failed" };
  }

  return { update: false };
}

export function fulfillmentPreparationDecision(
  order: {
    payment_status: string;
    status: string;
    supplier_status: string;
    supplier_reference: string | null;
    recipient_phone: string;
    refunded_amount_usd?: number | string | null;
  },
  mode: "dry_run" | "live_manual" | "check_status" | "automatic",
): { ready: true } | { ready: false; message: string } {
  const reference = order.supplier_reference?.trim() ?? "";
  const recoverable =
    reference.length > 0 &&
    (order.supplier_status === "failed" || order.supplier_status === "pending");

  // Read-only supplier status reconciliation may run after a refund so an
  // already-submitted transaction can still be resolved. New sends stay blocked.
  if (mode === "check_status") {
    if (!reference) {
      return { ready: false, message: "Status check requires an existing supplier reference." };
    }
    if (
      order.supplier_status === "pending" ||
      order.supplier_status === "processing" ||
      order.supplier_status === "failed"
    ) {
      return { ready: true };
    }
    return { ready: false, message: "Status check requires a claimed supplier reference." };
  }

  if (order.payment_status === "refunded" || Number(order.refunded_amount_usd ?? 0) > 0) {
    return { ready: false, message: "Refunded top-up orders cannot be fulfilled." };
  }

  if (order.payment_status !== "paid") {
    return { ready: false, message: "Paid top-up order required before fulfillment." };
  }

  if (order.status === "completed" || order.supplier_status === "successful") {
    return { ready: false, message: "Order is already completed." };
  }

  if (!order.recipient_phone.trim()) {
    return { ready: false, message: "Recipient phone is required before fulfillment." };
  }

  if (mode === "dry_run") {
    if (order.status !== "paid" && order.status !== "processing") {
      return {
        ready: false,
        message: "Top-up order must be in paid or processing status before fulfillment.",
      };
    }
    if (order.supplier_status === "failed") {
      return { ready: false, message: "Order requires review before fulfillment." };
    }
    return { ready: true };
  }

  if (mode === "automatic") {
    if (order.status === "failed" || order.supplier_status === "failed") {
      return { ready: false, message: "Automatic fulfillment does not recover a failed order." };
    }
    if (reference.length > 0 || order.supplier_status !== "not_sent") {
      return {
        ready: false,
        message: "Automatic fulfillment only sends an order that has not been sent.",
      };
    }
    if (order.status !== "paid" && order.status !== "processing") {
      return {
        ready: false,
        message: "Top-up order must be in paid or processing status before fulfillment.",
      };
    }
    return { ready: true };
  }

  if (recoverable) {
    return { ready: true };
  }

  if (order.status !== "paid" && order.status !== "processing") {
    return {
      ready: false,
      message: "Top-up order must be in paid or processing status before fulfillment.",
    };
  }

  if (order.supplier_status === "failed") {
    return { ready: false, message: "Order requires review before fulfillment." };
  }

  return { ready: true };
}

function classifyTransactionDisposition(transaction: Record<string, unknown>) {
  const status = transaction.status;
  const classMessage = isRecord(status) ? textAt(status, ["class", "message"]) : null;
  const statusMessage = isRecord(status)
    ? textAt(status, ["message"])
    : typeof status === "string"
      ? status.trim()
      : null;
  const transactionStatus = textAt(transaction, ["transaction_status"]);
  const label = (classMessage ?? statusMessage ?? transactionStatus ?? "").trim().toUpperCase();
  const statusClass = label.split("-")[0] ?? "";

  if (statusClass === "COMPLETED") {
    return "delivered" as const;
  }
  if (statusClass === "CREATED" || statusClass === "CONFIRMED" || statusClass === "SUBMITTED") {
    return "in_progress" as const;
  }
  if (statusClass === "REJECTED" || statusClass === "DECLINED" || statusClass === "CANCELLED") {
    return "rejected" as const;
  }
  if (statusClass === "REVERSED") {
    return "reversed" as const;
  }
  return "unknown" as const;
}

function statusSummary(transaction: Record<string, unknown>) {
  const status = transaction.status;
  const classMessage = isRecord(status) ? textAt(status, ["class", "message"]) : null;
  const statusMessage = isRecord(status) ? textAt(status, ["message"]) : typeof status === "string" ? status : null;
  const parts = [classMessage ? `class=${classMessage}` : null, statusMessage ? `status=${statusMessage}` : null]
    .filter((part): part is string => Boolean(part));
  return parts.join("; ") || "DT One transaction returned without a recognized status class.";
}

function transactionRecords(body: unknown):
  | { kind: "empty" }
  | { kind: "invalid" }
  | { kind: "records"; records: Record<string, unknown>[] } {
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return { kind: "empty" };
    }
    if (!body.every(isRecord)) {
      return { kind: "invalid" };
    }
    return { kind: "records", records: body };
  }

  if (isRecord(body)) {
    return { kind: "records", records: [body] };
  }

  return { kind: "invalid" };
}

function textAt(value: unknown, path: string[]) {
  let current = value;
  for (const key of path) {
    if (!isRecord(current)) {
      return null;
    }
    current = current[key];
  }

  if (typeof current === "string") {
    const trimmed = current.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof current === "number" && Number.isFinite(current)) {
    return String(current);
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
