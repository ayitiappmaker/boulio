// Trusted server-side verification for manual top-up refund reconcile.
// Never creates Stripe refunds. Callers must already be authorized operators.

import { centsToUsd, normalizeRefundCurrency, usdToCents } from './refundReconciliation.ts';

export type StripeRefundEvidence = {
  id: string;
  status: string | null;
  amountCents: number;
  currency: string;
  paymentIntentId: string | null;
};

export type ManualRefundVerifyInput = {
  orderId: string;
  expectedOrderId: string;
  orderPaymentIntentId: string | null;
  orderTotalUsd: number;
  stripeRefund: StripeRefundEvidence | null;
  actorAuthorized: boolean;
  actor: string | null;
};

export type ManualRefundVerifyResult =
  | {
      ok: true;
      paymentIntentId: string;
      stripeRefundId: string;
      amountUsd: number;
      currency: 'usd';
      actor: string;
    }
  | { ok: false; code: string; message: string };

export function verifyExistingStripeRefundForReconcile(
  input: ManualRefundVerifyInput
): ManualRefundVerifyResult {
  if (!input.actorAuthorized || !input.actor?.trim()) {
    return { ok: false, code: 'UNAUTHORIZED', message: 'Authorized operator identity is required.' };
  }
  if (input.orderId !== input.expectedOrderId) {
    return { ok: false, code: 'ORDER_MISMATCH', message: 'Order id mismatch.' };
  }
  if (!input.stripeRefund) {
    return { ok: false, code: 'STRIPE_REFUND_NOT_FOUND', message: 'Stripe refund could not be retrieved.' };
  }

  const refundId = input.stripeRefund.id.trim();
  if (!refundId) {
    return { ok: false, code: 'REFUND_ID_REQUIRED', message: 'Stripe refund id is required.' };
  }
  if ((input.stripeRefund.status ?? '').trim() !== 'succeeded') {
    return {
      ok: false,
      code: 'REFUND_NOT_SUCCEEDED',
      message: 'Only succeeded Stripe refunds can be reconciled.',
    };
  }

  const paymentIntentId = input.stripeRefund.paymentIntentId?.trim() || null;
  if (!paymentIntentId) {
    return { ok: false, code: 'PAYMENT_INTENT_REQUIRED', message: 'Stripe refund is missing a PaymentIntent.' };
  }
  if (!input.orderPaymentIntentId || input.orderPaymentIntentId !== paymentIntentId) {
    return {
      ok: false,
      code: 'PAYMENT_INTENT_MISMATCH',
      message: 'Stripe refund PaymentIntent does not match the order.',
    };
  }

  if (normalizeRefundCurrency(input.stripeRefund.currency) !== 'usd') {
    return { ok: false, code: 'CURRENCY_MISMATCH', message: 'Stripe refund currency must be usd.' };
  }

  if (!Number.isInteger(input.stripeRefund.amountCents) || input.stripeRefund.amountCents <= 0) {
    return { ok: false, code: 'AMOUNT_INVALID', message: 'Stripe refund amount is invalid.' };
  }

  const orderCents = usdToCents(input.orderTotalUsd);
  if (orderCents == null) {
    return { ok: false, code: 'AMOUNT_INVALID', message: 'Order total is invalid.' };
  }
  if (input.stripeRefund.amountCents > orderCents) {
    return {
      ok: false,
      code: 'REFUND_EXCEEDS_PAYMENT',
      message: 'Stripe refund amount exceeds the original payment.',
    };
  }

  return {
    ok: true,
    paymentIntentId,
    stripeRefundId: refundId,
    amountUsd: centsToUsd(input.stripeRefund.amountCents),
    currency: 'usd',
    actor: input.actor.trim(),
  };
}

export async function fetchStripeRefundById(input: {
  stripeSecretKey: string;
  refundId: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; refund: StripeRefundEvidence }
  | { ok: false; code: 'STRIPE_REFUND_NOT_FOUND' | 'STRIPE_REFUND_LOOKUP_FAILED' }
> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const refundId = input.refundId.trim();
  if (!refundId) {
    return { ok: false, code: 'STRIPE_REFUND_NOT_FOUND' };
  }

  try {
    const response = await fetchImpl(`https://api.stripe.com/v1/refunds/${encodeURIComponent(refundId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${input.stripeSecretKey}`,
      },
    });

    if (response.status === 404) {
      return { ok: false, code: 'STRIPE_REFUND_NOT_FOUND' };
    }
    if (!response.ok) {
      return { ok: false, code: 'STRIPE_REFUND_LOOKUP_FAILED' };
    }

    const payload = (await response.json().catch(() => null)) as {
      id?: string;
      status?: string | null;
      amount?: number | null;
      currency?: string | null;
      payment_intent?: string | { id?: string | null } | null;
    } | null;

    if (!payload?.id || typeof payload.amount !== 'number') {
      return { ok: false, code: 'STRIPE_REFUND_LOOKUP_FAILED' };
    }

    const paymentIntentId =
      typeof payload.payment_intent === 'string'
        ? payload.payment_intent.trim() || null
        : payload.payment_intent?.id?.trim() || null;

    return {
      ok: true,
      refund: {
        id: payload.id.trim(),
        status: payload.status ?? null,
        amountCents: payload.amount,
        currency: normalizeRefundCurrency(payload.currency),
        paymentIntentId,
      },
    };
  } catch {
    return { ok: false, code: 'STRIPE_REFUND_LOOKUP_FAILED' };
  }
}

export async function fetchStripeRefundsForCharge(input: {
  stripeSecretKey: string;
  chargeId: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; refunds: StripeRefundEvidence[] }
  | { ok: false; code: 'STRIPE_REFUND_LOOKUP_FAILED' }
> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const chargeId = input.chargeId.trim();
  if (!chargeId) {
    return { ok: false, code: 'STRIPE_REFUND_LOOKUP_FAILED' };
  }

  try {
    const response = await fetchImpl(
      `https://api.stripe.com/v1/refunds?charge=${encodeURIComponent(chargeId)}&limit=100`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${input.stripeSecretKey}`,
        },
      }
    );
    if (!response.ok) {
      return { ok: false, code: 'STRIPE_REFUND_LOOKUP_FAILED' };
    }
    const payload = (await response.json().catch(() => null)) as {
      data?: Array<{
        id?: string;
        status?: string | null;
        amount?: number | null;
        currency?: string | null;
        payment_intent?: string | { id?: string | null } | null;
      }>;
    } | null;

    const refunds = (payload?.data ?? [])
      .map((item) => {
        if (!item.id || typeof item.amount !== 'number') {
          return null;
        }
        const paymentIntentId =
          typeof item.payment_intent === 'string'
            ? item.payment_intent.trim() || null
            : item.payment_intent?.id?.trim() || null;
        return {
          id: item.id.trim(),
          status: item.status ?? null,
          amountCents: item.amount,
          currency: normalizeRefundCurrency(item.currency),
          paymentIntentId,
        } satisfies StripeRefundEvidence;
      })
      .filter((item): item is StripeRefundEvidence => item != null);

    return { ok: true, refunds };
  } catch {
    return { ok: false, code: 'STRIPE_REFUND_LOOKUP_FAILED' };
  }
}
