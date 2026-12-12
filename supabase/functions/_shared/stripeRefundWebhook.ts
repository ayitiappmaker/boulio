// Behavioral helpers for Stripe refund webhook HTTP responses.
// Persistence success / verified idempotent replay / genuinely irrelevant → 2xx.
// Unresolved valid refunds and incomplete evidence → retryable non-2xx.

import {
  expandChargeRefundedLedgerEntries,
  normalizeRefundCurrency,
  type RefundLedgerCandidate,
  type StripeRefundItem,
} from './refundReconciliation.ts';

export type RefundWebhookDecision =
  | {
      kind: 'ack';
      status: 200;
      code: string;
      message?: string;
      body?: Record<string, unknown>;
    }
  | {
      kind: 'retry';
      status: 503;
      code: string;
      message?: string;
      body?: Record<string, unknown>;
      needsStripeRefundList?: boolean;
    }
  | {
      kind: 'reject';
      status: 400;
      code: string;
      message?: string;
    };

export type RefundRpcResult = {
  result?: string | null;
  order_id?: string | null;
  refunded_amount_usd?: number | null;
  payment_status?: string | null;
  refund_conflict?: string | null;
} | null;

const PERMANENT_RPC_RESULTS = new Set([
  'payment_intent_mismatch',
  'currency_mismatch',
  'amount_invalid',
  'invalid_event',
  'refund_id_required',
  'payment_intent_required',
  'refund_exceeds_payment',
  'invalid_source',
  'unauthorized',
  'not_found',
]);

export function decideRefundNotSucceededYet(): RefundWebhookDecision {
  return { kind: 'ack', status: 200, code: 'IGNORED', message: 'Refund not succeeded yet.' };
}

export function decideMissingPaymentIntent(): RefundWebhookDecision {
  return { kind: 'ack', status: 200, code: 'IGNORED', message: 'Refund event missing payment intent.' };
}

export function decideIncompleteChargeRefundList(canFetchFromStripe: boolean): RefundWebhookDecision {
  if (canFetchFromStripe) {
    return {
      kind: 'retry',
      status: 503,
      code: 'REFUND_LIST_INCOMPLETE',
      message: 'charge.refunded refund list incomplete; retrieve from Stripe and retry.',
      needsStripeRefundList: true,
    };
  }
  return {
    kind: 'retry',
    status: 503,
    code: 'REFUND_LIST_REQUIRED',
    message: 'charge.refunded must include individual successful refunds.',
  };
}

export function decideRefundRpcOutcome(input: {
  rpcOk: boolean;
  data: RefundRpcResult;
  orderId?: string | null;
}): RefundWebhookDecision {
  if (!input.rpcOk) {
    return {
      kind: 'retry',
      status: 503,
      code: 'REFUND_RPC_UNAVAILABLE',
      body: { order_id: input.orderId ?? null },
    };
  }

  const result = input.data?.result ?? null;
  if (result == null || typeof result !== 'string' || !result.trim()) {
    return {
      kind: 'retry',
      status: 503,
      code: 'REFUND_RPC_MALFORMED',
      body: { order_id: input.orderId ?? input.data?.order_id ?? null },
    };
  }

  if (result === 'applied' || result === 'idempotent_replay') {
    return {
      kind: 'ack',
      status: 200,
      code: result === 'idempotent_replay' ? 'IDEMPOTENT_REPLAY' : 'APPLIED',
      body: {
        order_id: input.data?.order_id ?? input.orderId ?? null,
        refunded_amount_usd: input.data?.refunded_amount_usd ?? null,
        payment_status: input.data?.payment_status ?? null,
        refund_conflict: input.data?.refund_conflict ?? null,
      },
    };
  }

  if (result === 'queued') {
    return {
      kind: 'retry',
      status: 503,
      code: 'PAYMENT_NOT_CONFIRMED',
      message: 'Refund queued until payment confirmation; retry later.',
      body: {
        order_id: input.data?.order_id ?? input.orderId ?? null,
        payment_status: input.data?.payment_status ?? null,
      },
    };
  }

  if (PERMANENT_RPC_RESULTS.has(result)) {
    return {
      kind: 'ack',
      status: 200,
      code: result.toUpperCase(),
      body: {
        order_id: input.data?.order_id ?? input.orderId ?? null,
        refunded_amount_usd: input.data?.refunded_amount_usd ?? null,
        payment_status: input.data?.payment_status ?? null,
      },
    };
  }

  // Unexpected / unresolved results must retry so Stripe does not drop the event.
  return {
    kind: 'retry',
    status: 503,
    code: 'REFUND_RPC_UNEXPECTED',
    message: `Unresolved refund RPC result: ${result}`,
    body: {
      order_id: input.data?.order_id ?? input.orderId ?? null,
      rpc_result: result,
    },
  };
}

export function collectRefundLedgerEntries(input: {
  eventId: string;
  eventType: string;
  paymentIntentId: string;
  stripeEventCreated: number | null;
  currency: string | null | undefined;
  amountRefundedCents: number | null;
  amountCents: number | null;
  refundObjectId: string | null;
  refunds: StripeRefundItem[];
}):
  | { ok: true; entries: RefundLedgerCandidate[] }
  | { ok: false; code: 'REFUND_LIST_REQUIRED' | 'AMOUNT_INVALID'; incomplete: boolean } {
  if (input.eventType === 'charge.refunded') {
    const expanded = expandChargeRefundedLedgerEntries({
      eventId: input.eventId,
      paymentIntentId: input.paymentIntentId,
      currency: input.currency,
      amountRefundedCents: input.amountRefundedCents,
      refunds: input.refunds,
      stripeEventCreated: input.stripeEventCreated,
    });
    if (!expanded.ok) {
      return { ok: false, code: expanded.code, incomplete: true };
    }
    return { ok: true, entries: expanded.entries };
  }

  const refundId = input.refundObjectId?.trim() || null;
  const amountCents = input.amountCents;
  const currency = normalizeRefundCurrency(input.currency) || 'usd';
  if (!refundId || amountCents == null || amountCents <= 0) {
    return { ok: false, code: 'AMOUNT_INVALID', incomplete: false };
  }

  return {
    ok: true,
    entries: [
      {
        stripeEventId: input.eventId,
        stripeRefundId: refundId,
        paymentIntentId: input.paymentIntentId,
        amountCents,
        currency,
        stripeEventCreated: input.stripeEventCreated,
      },
    ],
  };
}

export function mapRefundWebhookDecisionToResponse(decision: RefundWebhookDecision) {
  const body = {
    ok: decision.kind === 'ack',
    code: decision.code,
    ...(decision.message ? { message: decision.message } : {}),
    ...(decision.kind !== 'reject' && decision.body ? decision.body : {}),
  };
  return { status: decision.status, body };
}
