// Pure Stripe refund reconciliation helpers for webhook + admin repair.
// Authoritative totals are computed in Postgres from the refund ledger.
// This module only validates inputs and expands charge.refunded snapshots.

export type StripeRefundItem = {
  id: string;
  amountCents: number;
  currency: string;
  status: string | null;
  paymentIntentId: string | null;
};

export type RefundLedgerCandidate = {
  stripeEventId: string;
  stripeRefundId: string;
  paymentIntentId: string;
  amountCents: number;
  currency: string;
  stripeEventCreated: number | null;
};

export function usdToCents(value: number | string) {
  const amount = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0) {
    return null;
  }
  const cents = Math.round(amount * 100);
  if (Math.abs(amount * 100 - cents) > 1e-8) {
    return null;
  }
  return cents;
}

export function centsToUsd(cents: number) {
  return Number((cents / 100).toFixed(2));
}

export function normalizeRefundCurrency(currency: string | null | undefined) {
  return (currency ?? '').trim().toLowerCase();
}

export function validateRefundLedgerCandidate(input: {
  paymentIntentId: string;
  currency: string;
  amountCents: number;
  stripeRefundId: string | null;
  orderPaymentIntentId: string | null;
}): { ok: true } | { ok: false; code: string } {
  if (!input.stripeRefundId?.trim()) {
    return { ok: false, code: 'REFUND_ID_REQUIRED' };
  }
  if (!input.paymentIntentId.trim()) {
    return { ok: false, code: 'PAYMENT_INTENT_REQUIRED' };
  }
  if (!input.orderPaymentIntentId || input.orderPaymentIntentId !== input.paymentIntentId.trim()) {
    return { ok: false, code: 'PAYMENT_INTENT_MISMATCH' };
  }
  if (normalizeRefundCurrency(input.currency) !== 'usd') {
    return { ok: false, code: 'CURRENCY_MISMATCH' };
  }
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    return { ok: false, code: 'AMOUNT_INVALID' };
  }
  return { ok: true };
}

/** Expand charge.refunded into individual successful refund ledger candidates. */
export function expandChargeRefundedLedgerEntries(input: {
  eventId: string;
  paymentIntentId: string;
  currency: string | null | undefined;
  amountRefundedCents: number | null;
  refunds: StripeRefundItem[];
  stripeEventCreated: number | null;
}):
  | { ok: true; entries: RefundLedgerCandidate[]; cumulativeCents: number | null }
  | { ok: false; code: 'REFUND_LIST_REQUIRED' | 'AMOUNT_INVALID' } {
  const succeeded = input.refunds.filter(
    (item) => item.id && (!item.status || item.status === 'succeeded') && item.amountCents > 0
  );
  if (succeeded.length === 0) {
    return { ok: false, code: 'REFUND_LIST_REQUIRED' };
  }

  const entries: RefundLedgerCandidate[] = succeeded.map((item, index) => ({
    stripeEventId: `${input.eventId}:refund:${item.id}`,
    stripeRefundId: item.id,
    paymentIntentId: item.paymentIntentId?.trim() || input.paymentIntentId,
    amountCents: item.amountCents,
    currency: normalizeRefundCurrency(item.currency || input.currency) || 'usd',
    stripeEventCreated: input.stripeEventCreated,
  }));

  if (input.amountRefundedCents != null) {
    if (!Number.isInteger(input.amountRefundedCents) || input.amountRefundedCents < 0) {
      return { ok: false, code: 'AMOUNT_INVALID' };
    }
    const listed = entries.reduce((sum, entry) => sum + entry.amountCents, 0);
    // If Stripe's cumulative is higher than the included refund list, the list is incomplete.
    if (listed < input.amountRefundedCents) {
      return { ok: false, code: 'REFUND_LIST_REQUIRED' };
    }
  }

  return {
    ok: true,
    entries,
    cumulativeCents: input.amountRefundedCents,
  };
}

export function isFulfillmentBlockedByRefund(order: {
  paymentStatus: string;
  refundedAmountUsd?: number | null;
}) {
  if (order.paymentStatus === 'refunded') {
    return true;
  }
  return typeof order.refundedAmountUsd === 'number' && order.refundedAmountUsd > 0;
}

export function evaluateManualRefundReconciliation(input: {
  orderId: string;
  expectedOrderId: string;
  paymentIntentId: string;
  currency: string;
  refundAmountCents: number;
  stripeRefundId: string;
  actorAuthorized: boolean;
  actor: string | null;
  orderPaymentIntentId: string | null;
}): { ok: true } | { ok: false; code: string } {
  if (!input.actorAuthorized || !input.actor?.trim()) {
    return { ok: false, code: 'UNAUTHORIZED' };
  }
  if (input.orderId !== input.expectedOrderId) {
    return { ok: false, code: 'ORDER_MISMATCH' };
  }
  return validateRefundLedgerCandidate({
    paymentIntentId: input.paymentIntentId,
    currency: input.currency,
    amountCents: input.refundAmountCents,
    stripeRefundId: input.stripeRefundId,
    orderPaymentIntentId: input.orderPaymentIntentId,
  });
}

/** @deprecated Kept for older unit tests during transition — prefer ledger helpers. */
export type RefundApplyInput = {
  orderId: string;
  paymentIntentId: string;
  currency: string;
  refundAmountCents: number;
  cumulativeRefundedCents: number | null;
  stripeEventId: string;
  stripeRefundId: string | null;
  stripeEventCreated: number | null;
  knownRefundIds?: string[];
  order: {
    id: string;
    totalUsd: number;
    paymentStatus: string;
    stripePaymentIntentId: string | null;
    refundedAmountUsd: number;
    supplierStatus: string;
    lastRefundEventCreated: number | null;
  };
};

export type RefundApplyDecision =
  | {
      ok: true;
      code: 'APPLY' | 'IDEMPOTENT_REPLAY';
      nextRefundedAmountUsd: number;
      paymentStatus: 'paid' | 'refunded';
      conflict: boolean;
      conflictReason: 'supplier_pending' | 'supplier_delivered' | null;
    }
  | {
      ok: false;
      code: string;
    };

/**
 * Client-side preview of ledger insertion. Authoritative total still comes from DB sum.
 * If stripeRefundId is already known, treat as idempotent replay without increasing the total.
 */
export function evaluateRefundApplication(input: RefundApplyInput): RefundApplyDecision {
  const basic = validateRefundLedgerCandidate({
    paymentIntentId: input.paymentIntentId,
    currency: input.currency,
    amountCents: input.refundAmountCents,
    stripeRefundId: input.stripeRefundId,
    orderPaymentIntentId: input.order.stripePaymentIntentId,
  });
  if (!basic.ok) {
    return basic;
  }
  if (input.order.id !== input.orderId) {
    return { ok: false, code: 'ORDER_MISMATCH' };
  }
  if (input.order.paymentStatus !== 'paid' && input.order.paymentStatus !== 'refunded') {
    return { ok: false, code: 'PAYMENT_NOT_CONFIRMED' };
  }

  const totalCents = usdToCents(input.order.totalUsd);
  if (totalCents == null) {
    return { ok: false, code: 'AMOUNT_INVALID' };
  }

  const known = new Set(input.knownRefundIds ?? []);
  const refundId = input.stripeRefundId!.trim();
  if (known.has(refundId)) {
    const already = usdToCents(input.order.refundedAmountUsd) ?? 0;
    return {
      ok: true,
      code: 'IDEMPOTENT_REPLAY',
      nextRefundedAmountUsd: centsToUsd(already),
      paymentStatus: already >= totalCents ? 'refunded' : 'paid',
      conflict: false,
      conflictReason: null,
    };
  }

  const alreadyCents = usdToCents(input.order.refundedAmountUsd) ?? 0;
  const nextCents = alreadyCents + input.refundAmountCents;
  if (nextCents > totalCents) {
    return { ok: false, code: 'REFUND_EXCEEDS_PAYMENT' };
  }

  // Cumulative snapshots must never be mixed as an additive total here.
  if (input.cumulativeRefundedCents != null && input.cumulativeRefundedCents !== nextCents && input.cumulativeRefundedCents !== alreadyCents) {
    // Snapshot is informational only for client preview; DB ignores it.
  }

  const conflictReason =
    input.order.supplierStatus === 'successful'
      ? 'supplier_delivered'
      : input.order.supplierStatus === 'pending' || input.order.supplierStatus === 'processing'
        ? 'supplier_pending'
        : null;

  return {
    ok: true,
    code: 'APPLY',
    nextRefundedAmountUsd: centsToUsd(nextCents),
    paymentStatus: nextCents >= totalCents ? 'refunded' : 'paid',
    conflict: conflictReason != null,
    conflictReason,
  };
}
