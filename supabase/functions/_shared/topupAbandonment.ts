import { acknowledgeTopupPayment, evaluateTopupPaymentIntentSucceeded, usdToCents, type PaymentIntentSnapshot, type StripeLookup } from './paymentIntegrity.ts';

export type AbandonmentClaim = {
  result: string;
  order_id?: string;
  payment_intent_id?: string | null;
  checkout_attempt?: number;
  total_usd?: number | string;
};

export async function abandonTopupOrder(input: {
  orderId: string;
  userId: string;
  environment: 'test' | 'live';
  claim: () => Promise<AbandonmentClaim | null>;
  finish: (attempt: number, intentId: string | null) => Promise<{ result?: string } | null>;
  retrieve: (intentId: string) => Promise<StripeLookup<PaymentIntentSnapshot>>;
  cancel: (intentId: string) => Promise<StripeLookup<PaymentIntentSnapshot>>;
  confirm: (amountCents: number, paymentIntentId: string) => Promise<{ result?: string } | null>;
}): Promise<'abandoned' | 'payment_confirmed' | 'processing' | 'forbidden' | 'blocked'> {
  try {
    const claim = await input.claim();
    if (!claim) return 'blocked';
    if (claim.result === 'abandoned') return 'abandoned';
    if (claim.result === 'forbidden' || claim.result === 'not_found') return 'forbidden';
    if (claim.result !== 'claimed' || claim.order_id !== input.orderId ||
        !Number.isSafeInteger(claim.checkout_attempt) || claim.checkout_attempt! < 0) return 'blocked';

    const intentId = claim.payment_intent_id ?? null;
    if (intentId) {
      const lookup = await input.retrieve(intentId);
      if (!lookup.ok || !matchesIntent(lookup.value, intentId, input, claim.total_usd)) return 'blocked';
      if (lookup.value.status === 'succeeded') {
        const decision = evaluateTopupPaymentIntentSucceeded({
          status: lookup.value.status,
          metadata: lookup.value.metadata,
          paymentIntentId: lookup.value.id,
          amount: lookup.value.amount,
          amountReceived: lookup.value.amountReceived,
          currency: lookup.value.currency,
          expectedCents: usdToCents(claim.total_usd),
          environment: input.environment,
        });
        if (!decision.confirm || decision.amountCents == null || !decision.paymentIntentId) return 'blocked';
        const confirmed = await input.confirm(decision.amountCents, decision.paymentIntentId);
        return acknowledgeTopupPayment(confirmed).ok ? 'payment_confirmed' : 'blocked';
      }
      if (lookup.value.status === 'processing') return 'processing';
      if (lookup.value.status !== 'canceled') {
        if (!['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(lookup.value.status)) return 'blocked';
        const canceled = await input.cancel(intentId);
        if (!canceled.ok || !matchesIntent(canceled.value, intentId, input, claim.total_usd) ||
            canceled.value.status !== 'canceled') return 'blocked';
      }
    }

    const finished = await input.finish(claim.checkout_attempt!, intentId);
    return finished?.result === 'abandoned' ? 'abandoned' : 'blocked';
  } catch {
    // A network or Stripe failure leaves the reservation in place for a safe retry.
    return 'blocked';
  }
}

function matchesIntent(
  intent: PaymentIntentSnapshot,
  intentId: string,
  input: { orderId: string; userId: string; environment: 'test' | 'live' },
  totalUsd: number | string | undefined
) {
  const cents = Number(totalUsd) * 100;
  return intent.id === intentId &&
    intent.livemode === (input.environment === 'live') &&
    intent.metadata.target_type === 'topup_order' &&
    intent.metadata.target_id === input.orderId &&
    intent.metadata.user_id === input.userId &&
    intent.metadata.environment === input.environment &&
    Number.isSafeInteger(cents) && intent.amount === cents && intent.currency === 'usd';
}
