// Server-side Stripe refund execution boundary.
// Payment verification is read-only.
// Never expose Stripe credentials or raw payment payloads.

export type RefundEnvironment = 'test' | 'live';

type RefundTarget =
  | {
      targetType?: 'topup_order';
      accountId?: never;
    }
  | {
      targetType: 'commercial_funding';
      accountId: string;
    };

function refundTargetType(input: RefundTarget): string {
  return input.targetType ?? 'topup_order';
}

function validRefundTarget(input: RefundTarget): boolean {
  return input.targetType === 'commercial_funding'
    ? typeof input.accountId === 'string'
      && input.accountId.trim().length > 0
    : (input.targetType === undefined
      || input.targetType === 'topup_order')
      && input.accountId === undefined;
}

export type RefundPaymentInput = RefundTarget & {
  stripeSecretKey: string;
  environment: RefundEnvironment;
  paymentIntentId: string;
  orderId: string;
  userId: string;
  orderTotalCents: number;
  refundAmountCents: number;
  fetchImpl?: typeof fetch;
};

type VerificationFailure = {
  ok: false;
  code: string;
};

export type VerifiedRefundPayment = {
  ok: true;
  paymentIntentId: string;
  chargeId: string;
  environment: RefundEnvironment;
  paidAmountCents: number;
  refundedAmountCents: number;
  remainingAmountCents: number;
};

export function parseRefundEnvironment(
  expectedLivemode: string | null | undefined
): RefundEnvironment | null {
  if (expectedLivemode === 'true') return 'live';
  if (expectedLivemode === 'false') return 'test';
  return null;
}

function positiveCents(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value > 0;
}

function nonnegativeCents(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0;
}

function asRecord(
  value: unknown
): Record<string, unknown> | null {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function objectId(value: unknown): string | null {
  if (typeof value === 'string') return value;

  const record = asRecord(value);

  return typeof record?.id === 'string'
    ? record.id
    : null;
}

export async function verifyStripeRefundPayment(
  input: RefundPaymentInput
): Promise<VerifiedRefundPayment | VerificationFailure> {
  if (
    !input.stripeSecretKey.trim()
    || !['test', 'live'].includes(input.environment)
    || !input.paymentIntentId.startsWith('pi_')
    || !input.orderId
    || !validRefundTarget(input)
    || !input.userId
    || !positiveCents(input.orderTotalCents)
    || !positiveCents(input.refundAmountCents)
    || input.refundAmountCents > input.orderTotalCents
  ) {
    return { ok: false, code: 'INVALID_PAYMENT_REQUEST' };
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const expectedLive = input.environment === 'live';

  try {
    const params = new URLSearchParams();
    params.append('expand[]', 'latest_charge');

    const response = await fetchImpl(
      'https://api.stripe.com/v1/payment_intents/'
        + encodeURIComponent(input.paymentIntentId)
        + '?' + params.toString(),
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${input.stripeSecretKey}`,
        },
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!response.ok) {
      return {
        ok: false,
        code: 'STRIPE_PAYMENT_LOOKUP_FAILED',
      };
    }

    const intent = asRecord(await response.json());

    if (
      !intent
      || intent.object !== 'payment_intent'
      || intent.id !== input.paymentIntentId
    ) {
      return { ok: false, code: 'PAYMENT_INTENT_MISMATCH' };
    }

    if (intent.livemode !== expectedLive) {
      return { ok: false, code: 'ENVIRONMENT_MISMATCH' };
    }

    if (
      intent.status !== 'succeeded'
      || intent.currency !== 'usd'
      || intent.amount !== input.orderTotalCents
      || intent.amount_received !== input.orderTotalCents
    ) {
      return { ok: false, code: 'PAYMENT_NOT_VERIFIED' };
    }

    const metadata = asRecord(intent.metadata);

    if (
      !metadata
      || metadata.target_type !== refundTargetType(input)
      || metadata.target_id !== input.orderId
      || (input.targetType === 'commercial_funding'
        && metadata.account_id !== input.accountId)
      || metadata.user_id !== input.userId
      || metadata.environment !== input.environment
    ) {
      return { ok: false, code: 'PAYMENT_METADATA_MISMATCH' };
    }

    const charge = asRecord(intent.latest_charge);

    if (
      !charge
      || charge.object !== 'charge'
      || typeof charge.id !== 'string'
      || !charge.id.startsWith('ch_')
      || objectId(charge.payment_intent) !== input.paymentIntentId
      || charge.livemode !== expectedLive
      || charge.currency !== 'usd'
      || charge.status !== 'succeeded'
      || charge.paid !== true
      || charge.captured !== true
      || charge.amount !== input.orderTotalCents
      || charge.amount_captured !== input.orderTotalCents
      || charge.disputed !== false
      || !nonnegativeCents(charge.amount_refunded)
      || charge.amount_refunded > input.orderTotalCents
    ) {
      return { ok: false, code: 'CHARGE_NOT_VERIFIED' };
    }

    const remaining =
      input.orderTotalCents - charge.amount_refunded;

    if (input.refundAmountCents > remaining) {
      return {
        ok: false,
        code: 'REFUND_EXCEEDS_STRIPE_BALANCE',
      };
    }

    return {
      ok: true,
      paymentIntentId: input.paymentIntentId,
      chargeId: charge.id,
      environment: input.environment,
      paidAmountCents: input.orderTotalCents,
      refundedAmountCents: charge.amount_refunded,
      remainingAmountCents: remaining,
    };
  } catch {
    return {
      ok: false,
      code: 'STRIPE_PAYMENT_LOOKUP_FAILED',
    };
  }
}

export type AuthorizedRefundSubmission = RefundTarget & {
  stripeSecretKey: string;
  submissionAuthorized: boolean;
  requestId: string;
  orderId: string;
  paymentIntentId: string;
  environment: RefundEnvironment;
  amountCents: number;
  idempotencyKey: string;
  fetchImpl?: typeof fetch;
};

export type RefundSubmissionOutcome =
  | {
      outcome: 'succeeded' | 'pending' | 'failed';
      stripeRefundId: string;
      paymentIntentId: string;
      amountCents: number;
      currency: 'usd';
    }
  | {
      outcome: 'outcome_unknown' | 'not_submitted';
      code: string;
    };

export function verifyStripeRefundExecutionEvidence(
  payload: unknown,
  input: RefundTarget & {
    requestId: string;
    orderId: string;
    paymentIntentId: string;
    environment: RefundEnvironment;
    amountCents: number;
  }
): RefundSubmissionOutcome {
  const refund = asRecord(payload);
  const metadata = asRecord(refund?.metadata);

  if (
    !validRefundTarget(input)
    || !refund
    || refund.object !== 'refund'
    || typeof refund.id !== 'string'
    || !refund.id.startsWith('re_')
    || objectId(refund.payment_intent) !== input.paymentIntentId
    || refund.amount !== input.amountCents
    || refund.currency !== 'usd'
    || !metadata
    || metadata.boulio_refund_request_id !== input.requestId
    || metadata.target_type !== refundTargetType(input)
    || metadata.target_id !== input.orderId
      || (input.targetType === 'commercial_funding'
        && metadata.account_id !== input.accountId)
    || metadata.environment !== input.environment
  ) {
    return {
      outcome: 'outcome_unknown',
      code: 'REFUND_EVIDENCE_MISMATCH',
    };
  }

  let outcome: 'succeeded' | 'pending' | 'failed';

  switch (refund.status) {
    case 'succeeded':
      outcome = 'succeeded';
      break;

    case 'pending':
    case 'requires_action':
      outcome = 'pending';
      break;

    case 'failed':
    case 'canceled':
      outcome = 'failed';
      break;

    default:
      return {
        outcome: 'outcome_unknown',
        code: 'REFUND_STATUS_UNRECOGNIZED',
      };
  }

  return {
    outcome,
    stripeRefundId: refund.id,
    paymentIntentId: input.paymentIntentId,
    amountCents: input.amountCents,
    currency: 'usd',
  };
}

export async function submitStripeRefund(
  input: AuthorizedRefundSubmission
): Promise<RefundSubmissionOutcome> {
  if (
    input.submissionAuthorized !== true
    || !input.stripeSecretKey.trim()
    || !input.requestId
    || !input.orderId
    || !validRefundTarget(input)
    || !input.paymentIntentId.startsWith('pi_')
    || !['test', 'live'].includes(input.environment)
    || !positiveCents(input.amountCents)
    || input.idempotencyKey
       !== (input.targetType === 'commercial_funding'
        ? `boulio-commercial-refund-${input.requestId}`
        : `boulio-topup-refund-${input.requestId}`)
  ) {
    return {
      outcome: 'not_submitted',
      code: 'INVALID_SUBMISSION_AUTHORIZATION',
    };
  }

  const params = new URLSearchParams();

  params.set('payment_intent', input.paymentIntentId);
  params.set('amount', String(input.amountCents));

  params.set(
    'metadata[boulio_refund_request_id]',
    input.requestId
  );

  params.set('metadata[target_type]', refundTargetType(input));

  if (input.targetType === 'commercial_funding') {
    params.set('metadata[account_id]', input.accountId);
  }
  params.set('metadata[target_id]', input.orderId);
  params.set('metadata[environment]', input.environment);

  const fetchImpl = input.fetchImpl ?? fetch;

  try {
    // Exactly one HTTP submission attempt.
    // Never retry an uncertain refund automatically.
    const response = await fetchImpl(
      'https://api.stripe.com/v1/refunds',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${input.stripeSecretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': input.idempotencyKey,
        },
        body: params.toString(),
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!response.ok) {
      return {
        outcome: 'outcome_unknown',
        code: 'STRIPE_REFUND_RESPONSE_UNCERTAIN',
      };
    }

    return verifyStripeRefundExecutionEvidence(
      await response.json(),
      input
    );
  } catch {
    return {
      outcome: 'outcome_unknown',
      code: 'STRIPE_REFUND_SUBMISSION_UNCERTAIN',
    };
  }
}

export type RefundRecoveryInput = RefundTarget & {
  userId?: string;
  orderTotalCents?: number;
  stripeSecretKey: string;
  requestId: string;
  orderId: string;
  paymentIntentId: string;
  environment: RefundEnvironment;
  amountCents: number;
  stripeRefundId?: string | null;
  fetchImpl?: typeof fetch;
};

export async function recoverStripeRefund(
  input: RefundRecoveryInput
): Promise<RefundSubmissionOutcome> {
  const unresolved = (
    code: string
  ): RefundSubmissionOutcome => ({
    outcome: 'outcome_unknown',
    code,
  });

  if (
    !input.stripeSecretKey.trim()
    || !input.requestId
    || !input.orderId
    || !validRefundTarget(input)
    || !input.paymentIntentId.startsWith('pi_')
    || !['test', 'live'].includes(input.environment)
    || !positiveCents(input.amountCents)
  ) {
    return unresolved('INVALID_RECOVERY_REQUEST');
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  if (
    input.targetType === 'commercial_funding'
    && (!input.userId
      || !positiveCents(input.orderTotalCents)
      || input.amountCents > input.orderTotalCents)
  ) {
    return unresolved('INVALID_COMMERCIAL_RECOVERY_IDENTITY');
  }

  const base = 'https:' + '//api.stripe.com/v1';

  const read = async (path: string): Promise<unknown> => {
    const response = await fetchImpl(base + path, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${input.stripeSecretKey}`,
      },
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      throw new Error('Stripe recovery lookup failed');
    }

    return await response.json();
  };

  try {
    // Verify the actual payment environment independently
    // of the refund metadata.
    const intent = asRecord(await read(
      '/payment_intents/'
        + encodeURIComponent(input.paymentIntentId)
    ));

    const metadata = asRecord(intent?.metadata);

    if (
      !intent
      || intent.object !== 'payment_intent'
      || intent.id !== input.paymentIntentId
      || intent.livemode !== (input.environment === 'live')
      || intent.currency !== 'usd'
      || (input.targetType === 'commercial_funding'
        && (
          intent.status !== 'succeeded'
          || intent.amount !== input.orderTotalCents
          || intent.amount_received !== input.orderTotalCents
          || metadata?.user_id !== input.userId
        ))
      || !metadata
      || metadata.target_type !== refundTargetType(input)
      || metadata.target_id !== input.orderId
      || (input.targetType === 'commercial_funding'
        && metadata.account_id !== input.accountId)
      || metadata.environment !== input.environment
    ) {
      return unresolved('RECOVERY_PAYMENT_MISMATCH');
    }

    // Prefer the durable Stripe refund identifier.
    if (input.stripeRefundId) {
      if (!input.stripeRefundId.startsWith('re_')) {
        return unresolved('INVALID_STORED_REFUND_ID');
      }

      const refund = asRecord(await read(
        '/refunds/'
          + encodeURIComponent(input.stripeRefundId)
      ));

      if (refund?.id !== input.stripeRefundId) {
        return unresolved('RECOVERY_REFUND_ID_MISMATCH');
      }

      return verifyStripeRefundExecutionEvidence(
        refund,
        input
      );
    }

    // No stored refund ID: search by original PaymentIntent.
    // Bound pagination and require a unique metadata match.
    const matches: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    let complete = false;

    for (let page = 0; page < 5; page++) {
      const params = new URLSearchParams({
        payment_intent: input.paymentIntentId,
        limit: '100',
      });

      if (cursor) {
        params.set('starting_after', cursor);
      }

      const result = asRecord(await read(
        '/refunds?' + params.toString()
      ));

      if (
        !result
        || result.object !== 'list'
        || !Array.isArray(result.data)
        || typeof result.has_more !== 'boolean'
      ) {
        return unresolved('RECOVERY_LIST_INVALID');
      }

      for (const item of result.data) {
        const refund = asRecord(item);

        if (
          !refund
          || typeof refund.id !== 'string'
          || !refund.id.startsWith('re_')
        ) {
          return unresolved('RECOVERY_LIST_INVALID');
        }

        const refundMetadata = asRecord(refund.metadata);

        if (
          refundMetadata?.boulio_refund_request_id
            === input.requestId
        ) {
          matches.push(refund);
        }
      }

      if (matches.length > 1) {
        return unresolved('MULTIPLE_REFUND_MATCHES');
      }

      if (!result.has_more) {
        complete = true;
        break;
      }

      const last = asRecord(
        result.data[result.data.length - 1]
      );

      if (
        typeof last?.id !== 'string'
        || last.id === cursor
      ) {
        return unresolved('RECOVERY_PAGINATION_INVALID');
      }

      cursor = last.id;
    }

    if (!complete) {
      return unresolved('RECOVERY_SEARCH_INCOMPLETE');
    }

    if (matches.length !== 1) {
      return unresolved('REFUND_NOT_LOCATED');
    }

    return verifyStripeRefundExecutionEvidence(
      matches[0],
      input
    );

  } catch {
    return unresolved('STRIPE_RECOVERY_LOOKUP_FAILED');
  }
}
