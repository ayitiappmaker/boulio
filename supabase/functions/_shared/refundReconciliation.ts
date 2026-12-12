// Pure Stripe refund reconciliation helpers for webhook + admin repair.
// Does not call Stripe, create refunds, or touch supplier credentials.

export type RefundApplyInput = {
  orderId: string;
  paymentIntentId: string;
  currency: string;
  refundAmountCents: number;
  cumulativeRefundedCents: number | null;
  stripeEventId: string;
  stripeRefundId: string | null;
  stripeEventCreated: number | null;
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
      code:
        | 'ORDER_MISMATCH'
        | 'PAYMENT_INTENT_MISMATCH'
        | 'CURRENCY_MISMATCH'
        | 'AMOUNT_INVALID'
        | 'REFUND_EXCEEDS_PAYMENT'
        | 'OUT_OF_ORDER_STALE'
        | 'ORDER_NOT_REFUNDABLE';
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

export function evaluateRefundApplication(input: RefundApplyInput): RefundApplyDecision {
  if (input.order.id !== input.orderId) {
    return { ok: false, code: 'ORDER_MISMATCH' };
  }

  const storedPi = input.order.stripePaymentIntentId?.trim() ?? '';
  if (!storedPi || storedPi !== input.paymentIntentId.trim()) {
    return { ok: false, code: 'PAYMENT_INTENT_MISMATCH' };
  }

  if (normalizeRefundCurrency(input.currency) !== 'usd') {
    return { ok: false, code: 'CURRENCY_MISMATCH' };
  }

  if (!Number.isInteger(input.refundAmountCents) || input.refundAmountCents <= 0) {
    return { ok: false, code: 'AMOUNT_INVALID' };
  }

  if (
    input.order.paymentStatus !== 'paid' &&
    input.order.paymentStatus !== 'refunded'
  ) {
    return { ok: false, code: 'ORDER_NOT_REFUNDABLE' };
  }

  const totalCents = usdToCents(input.order.totalUsd);
  if (totalCents == null) {
    return { ok: false, code: 'AMOUNT_INVALID' };
  }

  const alreadyCents = usdToCents(input.order.refundedAmountUsd) ?? 0;

  // Out-of-order protection for cumulative charge.refunded snapshots: ignore an
  // older cumulative total that would decrease the recorded refunded amount.
  if (
    input.cumulativeRefundedCents != null &&
    input.stripeEventCreated != null &&
    input.order.lastRefundEventCreated != null &&
    input.stripeEventCreated < input.order.lastRefundEventCreated &&
    input.cumulativeRefundedCents < alreadyCents
  ) {
    return { ok: false, code: 'OUT_OF_ORDER_STALE' };
  }

  let nextCents: number;
  if (input.cumulativeRefundedCents != null) {
    if (!Number.isInteger(input.cumulativeRefundedCents) || input.cumulativeRefundedCents < 0) {
      return { ok: false, code: 'AMOUNT_INVALID' };
    }
    nextCents = Math.max(alreadyCents, input.cumulativeRefundedCents);
  } else {
    nextCents = alreadyCents + input.refundAmountCents;
  }

  if (nextCents > totalCents) {
    return { ok: false, code: 'REFUND_EXCEEDS_PAYMENT' };
  }

  if (nextCents === alreadyCents) {
    return {
      ok: true,
      code: 'IDEMPOTENT_REPLAY',
      nextRefundedAmountUsd: centsToUsd(alreadyCents),
      paymentStatus: alreadyCents >= totalCents ? 'refunded' : 'paid',
      conflict: false,
      conflictReason: null,
    };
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

export function isFulfillmentBlockedByRefund(order: {
  paymentStatus: string;
  refundedAmountUsd?: number | null;
}) {
  if (order.paymentStatus === 'refunded') {
    return true;
  }
  return typeof order.refundedAmountUsd === 'number' && order.refundedAmountUsd > 0;
}

export type ManualReconcileInput = {
  orderId: string;
  expectedOrderId: string;
  paymentIntentId: string;
  currency: string;
  refundAmountCents: number;
  stripeRefundId: string;
  actorAuthorized: boolean;
  order: RefundApplyInput['order'];
};

export function evaluateManualRefundReconciliation(input: ManualReconcileInput): RefundApplyDecision | { ok: false; code: 'UNAUTHORIZED' } {
  if (!input.actorAuthorized) {
    return { ok: false, code: 'UNAUTHORIZED' };
  }
  if (input.orderId !== input.expectedOrderId) {
    return { ok: false, code: 'ORDER_MISMATCH' };
  }
  return evaluateRefundApplication({
    orderId: input.orderId,
    paymentIntentId: input.paymentIntentId,
    currency: input.currency,
    refundAmountCents: input.refundAmountCents,
    cumulativeRefundedCents: (usdToCents(input.order.refundedAmountUsd) ?? 0) + input.refundAmountCents,
    stripeEventId: `manual-reconcile:${input.stripeRefundId}`,
    stripeRefundId: input.stripeRefundId,
    stripeEventCreated: null,
    order: input.order,
  });
}
