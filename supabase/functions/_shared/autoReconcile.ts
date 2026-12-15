// Automatic status reconciliation scheduling.
// This module does not read credentials, call DT One, create payments, or
// claim a supplier submission. The lookup itself stays in fulfill-topup.

import { AUTO_FULFILLMENT_STALE_SECONDS } from "./autoFulfillment.ts";
import { parseGeneralCutoff } from "./automationAuthorization.ts";
import { reconciliationUpdate } from "./supplierRecovery.ts";

/** Same threshold used to reclaim stale fulfillment claims / intents. */
export const AUTO_RECONCILE_STALE_CLAIM_SECONDS = AUTO_FULFILLMENT_STALE_SECONDS;

export const AUTO_RECONCILE_ENABLED_VALUE = "enabled";
export const AUTO_RECONCILE_ACTION = "auto_reconcile";
export const AUTO_RECONCILE_TICK_MS = 30_000;
export const AUTO_RECONCILE_MAX_ATTEMPTS = 8;
export const AUTO_RECONCILE_WINDOW_MS = 2 * 60 * 60 * 1000;
export const AUTO_RECONCILE_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 900_000] as const;
export const AUTO_RECONCILE_STOP_CODE = "reconcile_stopped";
export const AUTO_RECONCILE_UNACCEPTED_CODE = "SUPPLIER_REQUEST_NOT_ACCEPTED";

export function isAutoReconcileEnabled(value: string | null | undefined) {
  return value?.trim() === AUTO_RECONCILE_ENABLED_VALUE;
}

/** Comma/whitespace-separated order UUID allowlist. Empty => no automatic reconciliation. */
export function parseAutoReconcileBetaOrderIds(value: string | null | undefined): Set<string> {
  const ids = new Set<string>();
  for (const part of (value ?? "").split(/[,\s]+/)) {
    const trimmed = part.trim().toLowerCase();
    if (trimmed) {
      ids.add(trimmed);
    }
  }
  return ids;
}

export function isAutoReconcileBetaOrderAuthorized(
  orderId: string,
  allowlistValue: string | null | undefined,
): boolean {
  const allowlist = parseAutoReconcileBetaOrderIds(allowlistValue);
  if (allowlist.size === 0) {
    return false;
  }
  return allowlist.has(orderId.trim().toLowerCase());
}

export type ReconcileOrderState = {
  id: string;
  created_at?: string | null;
  paid_at?: string | null;
  payment_status: string;
  refunded_amount_usd?: number | string | null;
  status: string;
  supplier_status: string;
  supplier_reference: string | null;
  updated_at?: string | null;
};

export type ReconcileCandidate = ReconcileOrderState & {
  created_at: string;
};

export type ReconcileAuditRecord = {
  target_id: string;
  supplier_reference: string | null;
  created_at: string;
  response_code: string | null;
};

export type ReconcileCheckResult = {
  lookupPerformed: boolean;
  outcome:
    | "delivered"
    | "pending"
    | "rejected"
    | "not_accepted"
    | "ambiguous"
    | "timeout"
    | "request_failed"
    | "finalize_rejected"
    | "not_ready";
  paymentStatus: string;
  orderStatus: string;
  supplierStatus: string;
  supplierReference: string;
};

export function reconcileEligibility(
  order: {
    payment_status: string;
    refunded_amount_usd?: number | string | null;
    status: string;
    supplier_status: string;
    supplier_reference: string | null;
    updated_at?: string | null;
  },
  timing?: {
    now?: number;
    staleAfterSeconds?: number;
  },
): { eligible: true; supplierReference: string } | { eligible: false; reason: string } {
  // Read-only status reconciliation may continue after a full or partial refund
  // so an already-submitted supplier reference can still be resolved. New sends
  // remain blocked by the fulfillment claim path and preparation checks.
  if (order.payment_status !== "paid" && order.payment_status !== "refunded") {
    return { eligible: false, reason: "payment_not_paid" };
  }
  if (order.status !== "processing") {
    return { eligible: false, reason: "order_not_processing" };
  }
  const supplierReference = order.supplier_reference?.trim() ?? "";
  if (!supplierReference) {
    return { eligible: false, reason: "reference_missing" };
  }
  if (order.supplier_status === "pending") {
    return { eligible: true, supplierReference };
  }
  // Interrupted claims can remain supplier_status=processing with a stored
  // reference. Only reconcile after the shared stale-claim threshold so an
  // active submission is never raced by a status lookup / resend.
  if (order.supplier_status === "processing") {
    const updatedAt = Date.parse(order.updated_at ?? "");
    const now = timing?.now ?? Date.now();
    const staleAfterSeconds = timing?.staleAfterSeconds ?? AUTO_RECONCILE_STALE_CLAIM_SECONDS;
    if (!Number.isFinite(updatedAt) || now - updatedAt < staleAfterSeconds * 1000) {
      return { eligible: false, reason: "supplier_claim_active" };
    }
    return { eligible: true, supplierReference };
  }
  return { eligible: false, reason: "supplier_not_pending" };
}

/**
 * A completed fulfillment intent means automatic submission finished, not that
 * airtime delivery succeeded. Delivery requires verified supplier evidence
 * (order.status=completed and supplier_status=successful).
 */
export function isDeliveryConfirmedFromOrder(order: {
  status: string;
  supplier_status: string;
}): boolean {
  return order.status === "completed" && order.supplier_status === "successful";
}

export type ReconcileDueDecision =
  | { due: true; attempts: number; supplierReference: string }
  | {
      due: false;
      reason: "ineligible" | "not_due" | "attempt_cap" | "window_elapsed" | "stopped";
      attempts: number;
      supplierReference: string | null;
    };

function referenceAudits(orderId: string, supplierReference: string, audits: ReconcileAuditRecord[]) {
  return audits
    .filter((audit) => audit.target_id === orderId && (audit.supplier_reference?.trim() ?? "") === supplierReference)
    .flatMap((audit) => {
      const time = Date.parse(audit.created_at);
      return Number.isFinite(time) ? [{ ...audit, time }] : [];
    })
    .sort((left, right) => left.time - right.time);
}

export function reconcileDueDecision(input: {
  now: number;
  order: ReconcileOrderState;
  audits: ReconcileAuditRecord[];
}): ReconcileDueDecision {
  const eligibility = reconcileEligibility(input.order, { now: input.now });
  if (!eligibility.eligible) {
    return { due: false, reason: "ineligible", attempts: 0, supplierReference: null };
  }

  const rows = referenceAudits(input.order.id, eligibility.supplierReference, input.audits);
  const attempts = rows.length;
  if (rows.some((row) => row.response_code === AUTO_RECONCILE_STOP_CODE || row.response_code === AUTO_RECONCILE_UNACCEPTED_CODE)) {
    return { due: false, reason: "stopped", attempts, supplierReference: eligibility.supplierReference };
  }
  if (attempts >= AUTO_RECONCILE_MAX_ATTEMPTS) {
    return { due: false, reason: "attempt_cap", attempts, supplierReference: eligibility.supplierReference };
  }
  const windowStart = rows[0]?.time;
  if (windowStart !== undefined && input.now - windowStart >= AUTO_RECONCILE_WINDOW_MS) {
    return { due: false, reason: "window_elapsed", attempts, supplierReference: eligibility.supplierReference };
  }
  if (attempts === 0) {
    return { due: true, attempts, supplierReference: eligibility.supplierReference };
  }

  const last = rows[rows.length - 1];
  const backoff = AUTO_RECONCILE_BACKOFF_MS[Math.min(attempts - 1, AUTO_RECONCILE_BACKOFF_MS.length - 1)];
  if (input.now - last.time < backoff) {
    return { due: false, reason: "not_due", attempts, supplierReference: eligibility.supplierReference };
  }
  return { due: true, attempts, supplierReference: eligibility.supplierReference };
}

export function selectDueReconcileOrder(input: {
  now: number;
  orders: ReconcileCandidate[];
  audits: ReconcileAuditRecord[];
}): { id: string; supplierReference: string } | null {
  const due = input.orders.flatMap((order) => {
    const decision = reconcileDueDecision({ now: input.now, order, audits: input.audits });
    if (!decision.due) {
      return [];
    }
    const rows = referenceAudits(order.id, decision.supplierReference, input.audits);
    return [{
      id: order.id,
      supplierReference: decision.supplierReference,
      attempts: decision.attempts,
      lastTime: rows.length === 0 ? null : rows[rows.length - 1].time,
      createdAt: Date.parse(order.created_at),
    }];
  });

  due.sort((left, right) => {
    if (left.attempts !== right.attempts) {
      return left.attempts - right.attempts;
    }
    const leftLast = left.lastTime ?? Number.NEGATIVE_INFINITY;
    const rightLast = right.lastTime ?? Number.NEGATIVE_INFINITY;
    if (leftLast !== rightLast) {
      return leftLast - rightLast;
    }
    const leftCreated = Number.isFinite(left.createdAt) ? left.createdAt : 0;
    const rightCreated = Number.isFinite(right.createdAt) ? right.createdAt : 0;
    if (leftCreated !== rightCreated) {
      return leftCreated - rightCreated;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });

  const selected = due[0];
  return selected ? { id: selected.id, supplierReference: selected.supplierReference } : null;
}

export function accumulateReconcilePage(input: {
  now: number;
  retained: ReconcileCandidate[];
  retainedAudits: ReconcileAuditRecord[];
  stops: Array<{ order: ReconcileCandidate; reason: "attempt_cap" | "window_elapsed" }>;
  batch: ReconcileCandidate[];
  batchAudits: ReconcileAuditRecord[];
  limit: number;
}): {
  retained: ReconcileCandidate[];
  audits: ReconcileAuditRecord[];
  stops: Array<{ order: ReconcileCandidate; reason: "attempt_cap" | "window_elapsed" }>;
  full: boolean;
  consumed: number;
} {
  const retained = [...input.retained];
  const stops = [...input.stops];
  const audits = [...input.retainedAudits, ...input.batchAudits];
  let consumed = 0;
  for (const order of input.batch) {
    consumed += 1;
    const decision = reconcileDueDecision({ now: input.now, order, audits });
    if (decision.reason === "stopped" || decision.reason === "ineligible" || decision.reason === "not_due") {
      continue;
    }
    if ((decision.reason === "attempt_cap" || decision.reason === "window_elapsed") && decision.supplierReference) {
      stops.push({ order, reason: decision.reason });
      continue;
    }
    if (!decision.due) {
      continue;
    }
    retained.push(order);
    if (retained.length >= input.limit) {
      return { retained, audits, stops, full: true, consumed };
    }
  }
  return { retained, audits, stops, full: false, consumed };
}

export type ReconcileScanCursor = { createdAt: string; id: string } | null;

/**
 * Build a due-order list query that applies beta eligibility before pagination,
 * so an authorized order remains discoverable behind many unauthorized rows.
 * Payment may be paid or refunded: reconciliation is read-only status lookup.
 */
export function buildDueBetaReconcileOrderQuery(input: {
  betaAllowlist: string | null | undefined;
  mode?: string | null;
  cutoff?: string | null;
  after?: ReconcileScanCursor;
  limit?: number;
  now?: number;
  staleAfterSeconds?: number;
}): { ok: true; path: string } | { ok: false; reason: "empty_allowlist" } {
  const general = input.mode === "general";
  const cutoff = general ? parseGeneralCutoff(input.cutoff) : null;
  const orderIds = general ? [] : [...parseAutoReconcileBetaOrderIds(input.betaAllowlist)];
  if ((general && !cutoff) || (!general && ((input.mode && input.mode !== "allowlist") || orderIds.length === 0))) {
    return { ok: false, reason: "empty_allowlist" };
  }
  const limit = Math.max(1, Math.min(input.limit ?? 50, 50));
  const now = input.now ?? Date.now();
  const staleAfterSeconds = input.staleAfterSeconds ?? AUTO_RECONCILE_STALE_CLAIM_SECONDS;
  const staleCutoff = new Date(now - staleAfterSeconds * 1000).toISOString();
  const cursor = input.after
    ? `&or=(created_at.gt.${encodeURIComponent(input.after.createdAt)},and(created_at.eq.${encodeURIComponent(input.after.createdAt)},id.gt.${encodeURIComponent(input.after.id)}))`
    : "";
  return {
    ok: true,
    path:
      `/rest/v1/topup_orders` +
      `?${general ? `created_at=gte.${encodeURIComponent(cutoff!)}` : `id=in.(${orderIds.join(",")})`}` +
      (general ? `&paid_at=gte.${encodeURIComponent(cutoff!)}` : "") +
      `&or=(payment_status.eq.paid,payment_status.eq.refunded)` +
      `&status=eq.processing` +
      `&or=(supplier_status.eq.pending,and(supplier_status.eq.processing,updated_at.lt.${encodeURIComponent(staleCutoff)}))` +
      `&supplier_reference=not.is.null` +
      `&select=id,payment_status,refunded_amount_usd,status,supplier_status,supplier_reference,created_at,paid_at,updated_at` +
      `&order=created_at.asc,id.asc` +
      `&limit=${limit}` +
      cursor,
  };
}

export function isBeforeReconcileCursor(order: { created_at: string; id: string }, cursor: { createdAt: string; id: string }) {
  const left = `${order.created_at}\u0000${order.id}`;
  const right = `${cursor.createdAt}\u0000${cursor.id}`;
  return left < right;
}

export async function scanReconcileOrders(input: {
  now: number;
  cursor: ReconcileScanCursor;
  scanLimit: number;
  pageSize: number;
  dueLimit: number;
  fetchPage: (after: ReconcileScanCursor, limit: number) => Promise<ReconcileCandidate[]>;
  fetchAudits: (orders: ReconcileCandidate[]) => Promise<ReconcileAuditRecord[]>;
}): Promise<{
  cursor: ReconcileScanCursor;
  orders: ReconcileCandidate[];
  audits: ReconcileAuditRecord[];
  stops: Array<{ order: ReconcileCandidate; reason: "attempt_cap" | "window_elapsed" }>;
  wrapped: boolean;
  examined: number;
}> {
  const origin = input.cursor;
  let cursor = input.cursor;
  let wrapped = false;
  let examined = 0;
  let completedCycle = false;
  let retained: ReconcileCandidate[] = [];
  let retainedAudits: ReconcileAuditRecord[] = [];
  let stops: Array<{ order: ReconcileCandidate; reason: "attempt_cap" | "window_elapsed" }> = [];

  while (examined < input.scanLimit && retained.length < input.dueLimit) {
    const limit = Math.min(input.pageSize, input.scanLimit - examined);
    const batch = await input.fetchPage(cursor, limit);
    if (batch.length === 0) {
      if (origin === null || wrapped) {
        cursor = null;
        completedCycle = true;
        break;
      }
      wrapped = true;
      cursor = null;
      continue;
    }

    const boundary = wrapped && origin
      ? batch.findIndex((order) => !isBeforeReconcileCursor(order, origin))
      : -1;
    const usable = boundary >= 0 ? batch.slice(0, boundary) : batch;
    examined += boundary >= 0 ? usable.length : batch.length;
    if (usable.length > 0) {
      const pageAudits = await input.fetchAudits(usable);
      const accumulated = accumulateReconcilePage({
        now: input.now,
        retained,
        retainedAudits,
        stops,
        batch: usable,
        batchAudits: pageAudits,
        limit: input.dueLimit,
      });
      retained = accumulated.retained;
      retainedAudits = accumulated.audits;
      stops = accumulated.stops;
      const last = usable[accumulated.consumed - 1];
      if (last) {
        cursor = { createdAt: last.created_at, id: last.id };
      }
      if (accumulated.full) {
        break;
      }
    }

    if (boundary >= 0 || batch.length < limit) {
      if (!wrapped && origin !== null && boundary < 0) {
        wrapped = true;
        cursor = null;
        continue;
      }
      cursor = null;
      completedCycle = true;
      break;
    }
  }

  return {
    cursor: completedCycle ? null : cursor,
    orders: retained,
    audits: retainedAudits,
    stops,
    wrapped,
    examined,
  };
}

export function classifyReconcileOrders(input: {
  now: number;
  orders: ReconcileCandidate[];
  audits: ReconcileAuditRecord[];
}): {
  stops: Array<{ order: ReconcileCandidate; reason: "attempt_cap" | "window_elapsed" }>;
  selected: { id: string; supplierReference: string } | null;
} {
  const stops: Array<{ order: ReconcileCandidate; reason: "attempt_cap" | "window_elapsed" }> = [];
  const selectable: ReconcileCandidate[] = [];
  for (const order of input.orders) {
    const decision = reconcileDueDecision({ now: input.now, order, audits: input.audits });
    if (decision.reason === "stopped") {
      continue;
    }
    if ((decision.reason === "attempt_cap" || decision.reason === "window_elapsed") && decision.supplierReference) {
      stops.push({ order, reason: decision.reason });
      continue;
    }
    selectable.push(order);
  }
  return {
    stops,
    selected: selectDueReconcileOrder({ now: input.now, orders: selectable, audits: input.audits }),
  };
}

function attemptCode(result: ReconcileCheckResult) {
  switch (result.outcome) {
    case "delivered":
      return "SUPPLIER_DELIVERED";
    case "pending":
      return "SUPPLIER_PENDING";
    case "rejected":
      return "SUPPLIER_REJECTED";
    case "not_accepted":
      return AUTO_RECONCILE_UNACCEPTED_CODE;
    case "ambiguous":
      return "SUPPLIER_STATUS_AMBIGUOUS";
    case "timeout":
      return "DTONE_TIMEOUT";
    case "finalize_rejected":
      return "FINALIZE_NOT_APPLIED";
    case "not_ready":
      return "FULFILLMENT_NOT_READY";
    default:
      return "DTONE_REQUEST_FAILED";
  }
}

export async function executeReconcileAttempt(input: {
  now: number;
  order: ReconcileOrderState;
  audits: ReconcileAuditRecord[];
  reconfirm: () => Promise<ReconcileOrderState | null>;
  beginAttempt: (supplierReference: string) => Promise<{ ok: true; id: string } | { ok: false }>;
  finishAttempt: (
    id: string,
    result: { code: string; ok: boolean; orderStatus: string; supplierStatus: string; supplierReference: string },
  ) => Promise<{ ok: boolean }>;
  checkStatus: (supplierReference: string) => Promise<ReconcileCheckResult>;
}): Promise<{
  code: string;
  lookupCalled: boolean;
  paymentStatus: string | null;
  supplierReference: string | null;
}> {
  const initial = reconcileDueDecision({ now: input.now, order: input.order, audits: input.audits });
  if (!initial.due) {
    return { code: initial.reason, lookupCalled: false, paymentStatus: input.order.payment_status, supplierReference: initial.supplierReference };
  }

  const fresh = await input.reconfirm();
  const freshEligibility = fresh
    ? reconcileEligibility(fresh, { now: input.now })
    : { eligible: false as const, reason: "missing" };
  if (!freshEligibility.eligible || freshEligibility.supplierReference !== initial.supplierReference) {
    return {
      code: "ELIGIBILITY_CHANGED",
      lookupCalled: false,
      paymentStatus: fresh?.payment_status ?? input.order.payment_status,
      supplierReference: fresh?.supplier_reference ?? null,
    };
  }

  const started = await input.beginAttempt(freshEligibility.supplierReference);
  if (!started.ok) {
    return {
      code: "AUDIT_INSERT_FAILED",
      lookupCalled: false,
      paymentStatus: fresh.payment_status,
      supplierReference: freshEligibility.supplierReference,
    };
  }

  const immediate = await input.reconfirm();
  const immediateEligibility = immediate
    ? reconcileEligibility(immediate, { now: input.now })
    : { eligible: false as const, reason: "missing" };
  if (!immediateEligibility.eligible || immediateEligibility.supplierReference !== freshEligibility.supplierReference) {
    await input.finishAttempt(started.id, {
      code: "ELIGIBILITY_CHANGED",
      ok: false,
      orderStatus: immediate?.status ?? fresh.status,
      supplierStatus: immediate?.supplier_status ?? fresh.supplier_status,
      supplierReference: freshEligibility.supplierReference,
    });
    return {
      code: "ELIGIBILITY_CHANGED",
      lookupCalled: false,
      paymentStatus: immediate?.payment_status ?? fresh.payment_status,
      supplierReference: immediate?.supplier_reference ?? freshEligibility.supplierReference,
    };
  }

  let checked: ReconcileCheckResult;
  try {
    checked = await input.checkStatus(immediateEligibility.supplierReference);
  } catch (error) {
    const timedOut = error instanceof Error && error.message.toLowerCase().includes("timed out");
    checked = {
      lookupPerformed: true,
      outcome: timedOut ? "timeout" : "request_failed",
      paymentStatus: immediate.payment_status,
      orderStatus: immediate.status,
      supplierStatus: immediate.supplier_status,
      supplierReference: immediateEligibility.supplierReference,
    };
  }

  const code = attemptCode(checked);
  const finished = await input.finishAttempt(started.id, {
    code,
    ok: checked.outcome === "delivered" || checked.outcome === "pending",
    orderStatus: checked.orderStatus,
    supplierStatus: checked.supplierStatus,
    supplierReference: immediateEligibility.supplierReference,
  });
  return {
    code: finished.ok ? code : "AUDIT_UPDATE_FAILED",
    lookupCalled: checked.lookupPerformed,
    paymentStatus: checked.paymentStatus,
    supplierReference: checked.supplierReference,
  };
}

export function reconcileOutcomeFromLookup(lookup: Parameters<typeof reconciliationUpdate>[0]): ReconcileCheckResult["outcome"] | "no_finalize" {
  if (lookup.kind === "not_accepted") {
    return "not_accepted";
  }
  if (lookup.kind !== "transaction") {
    return "ambiguous";
  }
  const update = reconciliationUpdate(lookup);
  if (!update.update) {
    return "no_finalize";
  }
  if (update.supplierStatus === "successful" && update.orderStatus === "completed") {
    return "delivered";
  }
  if (update.supplierStatus === "failed" && update.orderStatus === "failed") {
    return "rejected";
  }
  if (update.supplierStatus === "pending" && update.orderStatus === "processing") {
    return "pending";
  }
  return "no_finalize";
}

export async function runReconcileTick(input: {
  enabled: boolean;
  now: number;
  load: () => Promise<{
    orders: ReconcileCandidate[];
    audits: ReconcileAuditRecord[];
    stops?: Array<{ order: ReconcileCandidate; reason: "attempt_cap" | "window_elapsed" }>;
  }>;
  stop: (order: ReconcileCandidate, reason: "attempt_cap" | "window_elapsed") => Promise<void>;
  reconcile: (order: ReconcileCandidate) => Promise<void>;
}): Promise<{ selectedId: string | null; lookups: number; stops: number }> {
  if (!input.enabled) {
    return { selectedId: null, lookups: 0, stops: 0 };
  }

  const loaded = await input.load();
  const classified = classifyReconcileOrders({ now: input.now, orders: loaded.orders, audits: loaded.audits });
  const stops = [...(loaded.stops ?? []), ...classified.stops];
  for (const stop of stops) {
    await input.stop(stop.order, stop.reason);
  }
  if (!classified.selected) {
    return { selectedId: null, lookups: 0, stops: stops.length };
  }
  const order = loaded.orders.find((candidate) => candidate.id === classified.selected?.id);
  if (!order) {
    return { selectedId: null, lookups: 0, stops: stops.length };
  }
  await input.reconcile(order);
  return { selectedId: order.id, lookups: 1, stops: stops.length };
}

export function createReconcileScheduler(input: {
  intervalMs: number;
  runTick: () => Promise<void>;
  schedule?: (callback: () => void, delayMs: number) => void;
  log?: (message: string) => void;
}) {
  let running = false;
  let started = 0;
  const schedule = input.schedule ?? ((callback: () => void, delayMs: number) => {
    setTimeout(() => {
      try {
        callback();
      } catch (error) {
        input.log?.(error instanceof Error ? error.message : "reconcile timer failed");
      }
    }, delayMs);
  });

  const tick = () => {
    try {
      if (running) {
        return undefined;
      }
      running = true;
      started += 1;
      return Promise.resolve()
        .then(() => input.runTick())
        .catch((error: unknown) => {
          input.log?.(error instanceof Error ? error.message : "reconcile tick failed");
        })
        .finally(() => {
          running = false;
          try {
            schedule(tick, input.intervalMs);
          } catch (error) {
            input.log?.(error instanceof Error ? error.message : "reconcile timer failed");
          }
        });
    } catch (error) {
      running = false;
      input.log?.(error instanceof Error ? error.message : "reconcile timer failed");
      try {
        schedule(tick, input.intervalMs);
      } catch {
        input.log?.("reconcile timer failed");
      }
      return undefined;
    }
  };

  return {
    start() {
      try {
        schedule(tick, input.intervalMs);
      } catch (error) {
        input.log?.(error instanceof Error ? error.message : "reconcile timer failed");
      }
    },
    tick,
    get started() {
      return started;
    },
    get running() {
      return running;
    },
  };
}
