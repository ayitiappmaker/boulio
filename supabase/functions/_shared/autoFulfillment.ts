// Automatic first-send scheduling and supplier submission.
// This module does not read credentials, call DT One, or create payments.
//
// Phase 02H.10A: durable intents are enqueued inside confirm_topup_payment.
// A main-worker loop claims intents and calls fulfill-topup (mode=automatic)
// outside the Stripe webhook request lifecycle. Supplier submission still
// uses claim_topup_fulfillment and never recovers an ambiguous claim.

import { fulfillmentPreparationDecision } from "./supplierRecovery.ts";
import { parseGeneralCutoff } from "./automationAuthorization.ts";

export const AUTO_FULFILLMENT_ENABLED_VALUE = "enabled";
export const AUTO_FULFILLMENT_DISPATCH_FAILURE = "BOULIO_AUTO_FULFILLMENT dispatch_failed";
export const AUTO_FULFILLMENT_TICK_MS = 15_000;
export const AUTO_FULFILLMENT_STALE_SECONDS = 300;

export function isAutoFulfillmentEnabled(value: string | null | undefined) {
  return value?.trim() === AUTO_FULFILLMENT_ENABLED_VALUE;
}

/** Comma/whitespace-separated order UUID allowlist. Empty => no automatic processing. */
export function parseAutoFulfillmentBetaOrderIds(value: string | null | undefined): Set<string> {
  const ids = new Set<string>();
  for (const part of (value ?? "").split(/[,\s]+/)) {
    const trimmed = part.trim().toLowerCase();
    if (trimmed) {
      ids.add(trimmed);
    }
  }
  return ids;
}

export function isAutoFulfillmentBetaOrderAuthorized(
  orderId: string,
  allowlistValue: string | null | undefined,
): boolean {
  const allowlist = parseAutoFulfillmentBetaOrderIds(allowlistValue);
  if (allowlist.size === 0) {
    return false;
  }
  return allowlist.has(orderId.trim().toLowerCase());
}

export type FulfillmentIntentOutcome =
  | "completed"
  | "failed"
  | "cancelled"
  | "needs_review"
  | "pending";

export function classifyAutomaticIntentCompletion(input: {
  httpStatus: number;
  code: string | null | undefined;
  ok?: boolean;
}): { status: FulfillmentIntentOutcome; retryable: boolean } {
  const code = String(input.code ?? "").toUpperCase();
  if (code === "ORDER_COMPLETED" || code === "SUPPLIER_PENDING") {
    return { status: "completed", retryable: false };
  }
  if (
    code === "FULFILLMENT_ALREADY_CLAIMED" ||
    code === "FULFILLMENT_NOT_READY" ||
    code === "ORDER_NOT_FOUND"
  ) {
    return { status: "cancelled", retryable: false };
  }
  if (code === "DTONE_HTTP_ERROR") {
    return { status: "failed", retryable: false };
  }
  if (
    code === "FULFILLMENT_UNCONFIRMED" ||
    code === "DTONE_INVALID_RESPONSE" ||
    code === "SUPPLIER_REFERENCE_ALREADY_USED" ||
    code === "FULFILLMENT_FINALIZE_FAILED"
  ) {
    return { status: "needs_review", retryable: false };
  }
  if (input.httpStatus >= 500 || input.httpStatus === 0) {
    return { status: "pending", retryable: true };
  }
  return { status: "needs_review", retryable: false };
}

export function shouldProcessAutoFulfillmentIntent(input: {
  enabled: boolean;
  orderId: string;
  betaAllowlist: string | null | undefined;
  order: AutomaticOrderSnapshot | null;
}): { process: true } | { process: false; reason: string } {
  if (!input.enabled) {
    return { process: false, reason: "disabled" };
  }
  if (!isAutoFulfillmentBetaOrderAuthorized(input.orderId, input.betaAllowlist)) {
    return { process: false, reason: "not_beta_authorized" };
  }
  if (!input.order) {
    return { process: false, reason: "order_unavailable" };
  }
  if (
    input.order.payment_status === "refunded" ||
    Number(input.order.refunded_amount_usd ?? 0) > 0
  ) {
    return { process: false, reason: "blocked_refund" };
  }
  const decision = fulfillmentPreparationDecision(
    {
      payment_status: input.order.payment_status,
      status: input.order.status,
      supplier_status: input.order.supplier_status,
      supplier_reference: input.order.supplier_reference,
      recipient_phone: input.order.recipient_phone,
      refunded_amount_usd: input.order.refunded_amount_usd ?? 0,
    },
    "automatic",
  );
  if (!decision.ready) {
    return { process: false, reason: "not_eligible" };
  }
  return { process: true };
}

/**
 * Build a due-intent list query that applies beta eligibility before the limit,
 * so an authorized order remains discoverable behind many unauthorized intents.
 */
export function buildDueBetaIntentQuery(input: {
  betaAllowlist: string | null | undefined;
  mode?: string | null;
  cutoff?: string | null;
  limit?: number;
}): { ok: true; path: string; orderIds: string[] } | { ok: false; reason: "empty_allowlist" } {
  const general = input.mode === "general";
  const cutoff = general ? parseGeneralCutoff(input.cutoff) : null;
  const orderIds = general ? [] : [...parseAutoFulfillmentBetaOrderIds(input.betaAllowlist)];
  if ((general && !cutoff) || (!general && ((input.mode && input.mode !== "allowlist") || orderIds.length === 0))) {
    return { ok: false, reason: "empty_allowlist" };
  }
  const limit = Math.max(1, Math.min(input.limit ?? 50, 200));
  const inList = orderIds.map((id) => encodeURIComponent(id)).join(",");
  return {
    ok: true,
    orderIds,
    path:
      `/rest/v1/topup_fulfillment_intents` +
      `?${general ? `created_at=gte.${encodeURIComponent(cutoff!)}` : `order_id=in.(${inList})`}` +
      `&or=(status.eq.pending,status.eq.processing)` +
      `&select=order_id,status,attempts,created_at,claimed_at` +
      `&order=created_at.asc,order_id.asc` +
      `&limit=${limit}`,
  };
}

export function isDueFulfillmentIntent(
  intent: { status: string; claimed_at: string | null },
  nowMs: number,
  staleAfterSeconds = AUTO_FULFILLMENT_STALE_SECONDS,
): boolean {
  if (intent.status === "pending") {
    return true;
  }
  if (intent.status !== "processing" || !intent.claimed_at) {
    return false;
  }
  const claimedAt = Date.parse(intent.claimed_at);
  return Number.isFinite(claimedAt) && nowMs - claimedAt >= staleAfterSeconds * 1000;
}

/**
 * After reclaiming a stale intent, classify the order before any supplier call.
 * Existing supplier references are never blindly resent.
 */
export function evaluateInterruptedAutomaticIntent(order: AutomaticOrderSnapshot):
  | { action: "submit_first_send" }
  | {
      action: "mark";
      status: Exclude<FulfillmentIntentOutcome, "pending">;
      code: string;
      message: string;
    } {
  if (order.payment_status === "refunded" || Number(order.refunded_amount_usd ?? 0) > 0) {
    return {
      action: "mark",
      status: "cancelled",
      code: "BLOCKED_REFUND",
      message: "Refund recorded before automatic fulfillment.",
    };
  }

  if (order.status === "completed" || order.supplier_status === "successful") {
    return {
      action: "mark",
      status: "completed",
      code: "ALREADY_DELIVERED",
      message: "Order already shows confirmed supplier delivery.",
    };
  }

  const supplierReference = order.supplier_reference?.trim() ?? "";
  if (supplierReference) {
    return {
      action: "mark",
      status: "needs_review",
      code: "EXISTING_SUPPLIER_CLAIM",
      message:
        "An unresolved supplier reference already exists. Automatic first-send will not resend; use Check Status.",
    };
  }

  const decision = fulfillmentPreparationDecision(
    {
      payment_status: order.payment_status,
      status: order.status,
      supplier_status: order.supplier_status,
      supplier_reference: order.supplier_reference,
      recipient_phone: order.recipient_phone,
      refunded_amount_usd: order.refunded_amount_usd ?? 0,
    },
    "automatic",
  );
  if (!decision.ready) {
    return {
      action: "mark",
      status: "cancelled",
      code: "NOT_ELIGIBLE",
      message: decision.message,
    };
  }

  return { action: "submit_first_send" };
}

export function interpretIntentCompletionResult(payload: unknown): {
  accepted: boolean;
  result: string;
} {
  if (typeof payload !== "object" || payload === null) {
    return { accepted: false, result: "invalid_response" };
  }
  const result = String((payload as { result?: unknown }).result ?? "");
  return {
    accepted: result === "completed",
    result: result || "unknown",
  };
}

export type AutomaticOrderSnapshot = {
  created_at?: string | null;
  paid_at?: string | null;
  payment_status: string;
  status: string;
  supplier_status: string;
  supplier_reference: string | null;
  recipient_phone: string;
  refunded_amount_usd?: number | string | null;
};

export type AutomaticScheduleReason =
  | "disabled"
  | "not_first_confirmation"
  | "not_topup"
  | "order_unavailable"
  | "not_eligible"
  | "dispatch_failed"
  | "scheduled";

export function automaticScheduleDecision(input: {
  enabled: boolean;
  confirmationResult: string | null | undefined;
  targetType: string;
  order: AutomaticOrderSnapshot | null;
}): { schedule: true } | { schedule: false; reason: Exclude<AutomaticScheduleReason, "dispatch_failed" | "scheduled"> } {
  if (!input.enabled) {
    return { schedule: false, reason: "disabled" };
  }
  if (input.confirmationResult !== "paid") {
    return { schedule: false, reason: "not_first_confirmation" };
  }
  if (input.targetType !== "topup_order") {
    return { schedule: false, reason: "not_topup" };
  }
  if (!input.order) {
    return { schedule: false, reason: "order_unavailable" };
  }

  // confirm_topup_payment has already set payment_status and status to paid.
  // Supplier fields are unchanged by that update, so the pre-confirm snapshot
  // is the right source for them.
  if (
    input.order.payment_status === "refunded" ||
    Number(input.order.refunded_amount_usd ?? 0) > 0
  ) {
    return { schedule: false, reason: "not_eligible" };
  }

  const decision = fulfillmentPreparationDecision(
    {
      payment_status: "paid",
      status: "paid",
      supplier_status: input.order.supplier_status,
      supplier_reference: input.order.supplier_reference,
      recipient_phone: input.order.recipient_phone,
      refunded_amount_usd: input.order.refunded_amount_usd ?? 0,
    },
    "automatic",
  );
  if (!decision.ready) {
    return { schedule: false, reason: "not_eligible" };
  }
  return { schedule: true };
}

export type WaitUntil = (task: Promise<unknown>) => void;

export function scheduleAutomaticFulfillment(input: {
  enabled: boolean;
  confirmationResult: string | null | undefined;
  targetType: string;
  targetId: string;
  order: AutomaticOrderSnapshot | null;
  baseUrl: string;
  serviceRoleKey: string;
  fulfillmentAdminSecret: string;
  waitUntil: WaitUntil;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}): { scheduled: boolean; reason: AutomaticScheduleReason } {
  const decision = automaticScheduleDecision(input);
  if (!decision.schedule) {
    return { scheduled: false, reason: decision.reason };
  }

  const baseUrl = input.baseUrl.trim().replace(/\/$/, "");
  const serviceRoleKey = input.serviceRoleKey.trim();
  const fulfillmentAdminSecret = input.fulfillmentAdminSecret.trim();
  const targetId = input.targetId.trim();
  if (!baseUrl || !serviceRoleKey || !fulfillmentAdminSecret || !targetId || typeof input.waitUntil !== "function") {
    input.log?.(AUTO_FULFILLMENT_DISPATCH_FAILURE);
    return { scheduled: false, reason: "dispatch_failed" };
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const task = fetchImpl(`${baseUrl}/functions/v1/fulfill-topup`, {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        "x-fulfillment-admin-secret": fulfillmentAdminSecret,
      },
      body: JSON.stringify({
        target_type: "topup_order",
        target_id: targetId,
        mode: "automatic",
      }),
    }).then(
      async (response) => {
        await response.arrayBuffer().catch(() => undefined);
        return response.ok;
      },
      () => {
        input.log?.(AUTO_FULFILLMENT_DISPATCH_FAILURE);
        return false;
      },
    );
    input.waitUntil(task);
  } catch {
    input.log?.(AUTO_FULFILLMENT_DISPATCH_FAILURE);
    return { scheduled: false, reason: "dispatch_failed" };
  }

  return { scheduled: true, reason: "scheduled" };
}

export type SupplierSendResult =
  | { kind: "success" }
  | { kind: "pending" }
  | { kind: "rejected"; httpStatus: number }
  | {
      kind: "ambiguous";
      code: "FULFILLMENT_UNCONFIRMED" | "DTONE_INVALID_RESPONSE" | "SUPPLIER_REFERENCE_ALREADY_USED";
    };

export type AutomaticClaimResult =
  | { ok: true; claimed: true; supplierReference: string }
  | { ok: true; claimed: false }
  | { ok: false };

export type AutomaticExecution = {
  ok: boolean;
  httpStatus: number;
  code: string;
  message: string;
  supplierCalled: boolean;
  orderStatus: string;
  supplierStatus: string;
  supplierReference: string | null;
};

export async function executeAutomaticFirstSend(input: {
  order: AutomaticOrderSnapshot & { id: string };
  externalId: string;
  claim: (orderId: string, externalId: string) => Promise<AutomaticClaimResult>;
  finalize: (
    orderId: string,
    update: {
      supplierStatus: "successful" | "pending" | "failed";
      orderStatus: "completed" | "processing" | "failed";
      supplierReference: string;
    },
  ) => Promise<{ ok: boolean; finalized: boolean }>;
  send: (externalId: string) => Promise<SupplierSendResult>;
}): Promise<AutomaticExecution> {
  const unchanged = {
    orderStatus: input.order.status,
    supplierStatus: input.order.supplier_status,
    supplierReference: input.order.supplier_reference,
  };
  const decision = fulfillmentPreparationDecision(input.order, "automatic");
  if (!decision.ready) {
    return {
      ok: false,
      httpStatus: 409,
      code: "FULFILLMENT_NOT_READY",
      message: decision.message,
      supplierCalled: false,
      ...unchanged,
    };
  }

  let claim: AutomaticClaimResult;
  try {
    claim = await input.claim(input.order.id, input.externalId);
  } catch {
    claim = { ok: false };
  }
  if (!claim.ok) {
    return {
      ok: false,
      httpStatus: 500,
      code: "FULFILLMENT_CLAIM_FAILED",
      message: "Failed to atomically claim this order for fulfillment. No DT One request was sent.",
      supplierCalled: false,
      ...unchanged,
    };
  }
  if (!claim.claimed) {
    return {
      ok: false,
      httpStatus: 409,
      code: "FULFILLMENT_ALREADY_CLAIMED",
      message: "This order is already claimed or resolved. No new DT One request was sent.",
      supplierCalled: false,
      ...unchanged,
    };
  }

  const supplierReference = claim.supplierReference;
  let sendResult: SupplierSendResult;
  try {
    sendResult = await input.send(supplierReference);
  } catch {
    sendResult = { kind: "ambiguous", code: "FULFILLMENT_UNCONFIRMED" };
  }

  const outcome = classifyAutomaticOutcome(sendResult);
  let finalized: { ok: boolean; finalized: boolean };
  try {
    finalized = await input.finalize(input.order.id, {
      supplierStatus: outcome.supplierStatus,
      orderStatus: outcome.orderStatus,
      supplierReference,
    });
  } catch {
    finalized = { ok: false, finalized: false };
  }
  if (!finalized.ok || !finalized.finalized) {
    return {
      ok: false,
      httpStatus: 500,
      code: "FULFILLMENT_FINALIZE_FAILED",
      message: "The supplier call completed but the database could not be updated. This requires manual review before any retry.",
      supplierCalled: true,
      orderStatus: "processing",
      supplierStatus: "processing",
      supplierReference,
    };
  }

  return {
    ok: outcome.ok,
    httpStatus: outcome.httpStatus,
    code: outcome.code,
    message: outcome.message,
    supplierCalled: true,
    orderStatus: outcome.orderStatus,
    supplierStatus: outcome.supplierStatus,
    supplierReference,
  };
}

function classifyAutomaticOutcome(result: SupplierSendResult): {
  ok: boolean;
  httpStatus: number;
  code: string;
  message: string;
  supplierStatus: "successful" | "pending" | "failed";
  orderStatus: "completed" | "processing" | "failed";
} {
  if (result.kind === "success") {
    return {
      ok: true,
      httpStatus: 200,
      code: "ORDER_COMPLETED",
      message: "DT One returned confirmed success. Order was marked completed.",
      supplierStatus: "successful",
      orderStatus: "completed",
    };
  }
  if (result.kind === "pending") {
    return {
      ok: true,
      httpStatus: 200,
      code: "SUPPLIER_PENDING",
      message: "DT One returned a pending response. Order remains processing.",
      supplierStatus: "pending",
      orderStatus: "processing",
    };
  }
  if (result.kind === "rejected") {
    return {
      ok: false,
      httpStatus: result.httpStatus >= 400 ? result.httpStatus : 502,
      code: "DTONE_HTTP_ERROR",
      message: "DT One rejected the fulfillment request. The payment remains paid.",
      supplierStatus: "failed",
      orderStatus: "failed",
    };
  }
  return {
    ok: false,
    httpStatus: result.code === "SUPPLIER_REFERENCE_ALREADY_USED" ? 409 : 502,
    code: result.code,
    message: ambiguousMessage(result.code),
    supplierStatus: "pending",
    orderStatus: "processing",
  };
}

function ambiguousMessage(code: "FULFILLMENT_UNCONFIRMED" | "DTONE_INVALID_RESPONSE" | "SUPPLIER_REFERENCE_ALREADY_USED") {
  if (code === "SUPPLIER_REFERENCE_ALREADY_USED") {
    return "DT One already has a transaction for this supplier reference. No additional transaction was created.";
  }
  if (code === "DTONE_INVALID_RESPONSE") {
    return "DT One returned an invalid response. Order was claimed and left pending.";
  }
  return "DT One request could not be confirmed. Order was claimed and left pending.";
}
