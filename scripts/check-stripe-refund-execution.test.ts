import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseRefundEnvironment,
  verifyStripeRefundPayment,
  submitStripeRefund,
  recoverStripeRefund,
} from '../supabase/functions/_shared/stripeRefundExecution.ts';

const payment = {
  stripeSecretKey: 'sk_test_synthetic',
  environment: 'test' as const,
  paymentIntentId: 'pi_synthetic',
  orderId: 'order-synthetic',
  userId: 'user-synthetic',
  orderTotalCents: 599,
  refundAmountCents: 200,
};

const intent = {
  object: 'payment_intent',
  id: payment.paymentIntentId,
  livemode: false,
  status: 'succeeded',
  currency: 'usd',
  amount: 599,
  amount_received: 599,
  metadata: {
    target_type: 'topup_order',
    target_id: payment.orderId,
    user_id: payment.userId,
    environment: 'test',
  },
  latest_charge: {
    object: 'charge',
    id: 'ch_synthetic',
    payment_intent: payment.paymentIntentId,
    livemode: false,
    currency: 'usd',
    status: 'succeeded',
    paid: true,
    captured: true,
    amount: 599,
    amount_captured: 599,
    disputed: false,
    amount_refunded: 0,
  },
};

function mockResponse(payload: unknown, status = 200) {
  return (async () =>
    new Response(JSON.stringify(payload), { status })
  ) as typeof fetch;
}

test('Explicit environment configuration required', () => {
  assert.equal(parseRefundEnvironment('true'), 'live');
  assert.equal(parseRefundEnvironment('false'), 'test');
  assert.equal(parseRefundEnvironment(undefined), null);
  assert.equal(parseRefundEnvironment('invalid'), null);
});

test('Verified payment accepted', async () => {
  const result = await verifyStripeRefundPayment({
    ...payment,
    fetchImpl: mockResponse(intent),
  });

  assert.equal(result.ok, true);

  if (result.ok) {
    assert.equal(result.remainingAmountCents, 599);
  }
});

const invalidPayments = [
  ['Wrong payment identity', { id: 'pi_other' }],
  ['Wrong environment', { livemode: true }],
  ['Wrong currency', { currency: 'eur' }],
  ['Wrong amount', { amount: 600 }],
  ['Unpaid intent', { status: 'processing' }],
  ['Wrong owner', {
    metadata: { ...intent.metadata, user_id: 'other' },
  }],
  ['Wrong order', {
    metadata: { ...intent.metadata, target_id: 'other' },
  }],
  ['Missing metadata', { metadata: {} }],
  ['Disputed charge', {
    latest_charge: {
      ...intent.latest_charge, disputed: true,
    },
  }],
  ['Uncaptured charge', {
    latest_charge: {
      ...intent.latest_charge, captured: false,
    },
  }],
  ['Insufficient refundable balance', {
    latest_charge: {
      ...intent.latest_charge, amount_refunded: 400,
    },
  }],
  ['Missing charge', { latest_charge: null }],
] as const;

for (const [name, override] of invalidPayments) {
  test(name, async () => {
    const result = await verifyStripeRefundPayment({
      ...payment,
      fetchImpl: mockResponse({ ...intent, ...override }),
    });

    assert.equal(result.ok, false);
  });
}

test('Payment lookup failure rejected', async () => {
  const result = await verifyStripeRefundPayment({
    ...payment,
    fetchImpl: mockResponse({}, 503),
  });

  assert.equal(result.ok, false);
});

const submission = {
  stripeSecretKey: 'sk_test_synthetic',
  submissionAuthorized: true,
  requestId: 'request-synthetic',
  orderId: payment.orderId,
  paymentIntentId: payment.paymentIntentId,
  environment: 'test' as const,
  amountCents: 200,
  idempotencyKey: 'boulio-topup-refund-request-synthetic',
};

const refund = {
  object: 'refund',
  id: 're_synthetic',
  payment_intent: payment.paymentIntentId,
  amount: 200,
  currency: 'usd',
  status: 'succeeded',
  metadata: {
    boulio_refund_request_id: submission.requestId,
    target_type: 'topup_order',
    target_id: submission.orderId,
    environment: 'test',
  },
};

test('Authorized submission sends exactly one request', async () => {
  let calls = 0;

  const result = await submitStripeRefund({
    ...submission,
    fetchImpl: async (url, options) => {
      calls++;

      assert.equal(
        String(url),
        'https:' + '//api.stripe.com/v1/refunds'
      );

      assert.equal(options?.method, 'POST');

      const headers = new Headers(options?.headers);

      assert.equal(
        headers.get('Idempotency-Key'),
        submission.idempotencyKey
      );

      const body = new URLSearchParams(String(options?.body));

      assert.equal(body.get('amount'), '200');

      assert.equal(
        body.get('payment_intent'),
        submission.paymentIntentId
      );

      assert.equal(
        body.get('metadata[boulio_refund_request_id]'),
        submission.requestId
      );

      return new Response(JSON.stringify(refund));
    },
  });

  assert.equal(calls, 1);
  assert.equal(result.outcome, 'succeeded');
});

for (const override of [
  { submissionAuthorized: false },
  { idempotencyKey: 'incorrect' },
]) {
  test('Invalid authorization prevents submission', async () => {
    let calls = 0;

    const result = await submitStripeRefund({
      ...submission,
      ...override,
      fetchImpl: async () => {
        calls++;
        throw new Error('Unexpected request');
      },
    });

    assert.equal(calls, 0);
    assert.equal(result.outcome, 'not_submitted');
  });
}

for (const [status, expected] of [
  ['pending', 'pending'],
  ['requires_action', 'pending'],
  ['failed', 'failed'],
  ['canceled', 'failed'],
  ['unexpected', 'outcome_unknown'],
] as const) {
  test(`Stripe status ${status}`, async () => {
    const result = await submitStripeRefund({
      ...submission,
      fetchImpl: mockResponse({ ...refund, status }),
    });

    assert.equal(result.outcome, expected);
  });
}

for (const override of [
  { amount: 201 },
  { currency: 'eur' },
  { payment_intent: 'pi_other' },
  { metadata: {} },
]) {
  test('Mismatched refund evidence remains unresolved', async () => {
    const result = await submitStripeRefund({
      ...submission,
      fetchImpl: mockResponse({ ...refund, ...override }),
    });

    assert.equal(result.outcome, 'outcome_unknown');
  });
}

test('Stripe HTTP failure remains unresolved', async () => {
  const result = await submitStripeRefund({
    ...submission,
    fetchImpl: mockResponse({}, 503),
  });

  assert.equal(result.outcome, 'outcome_unknown');
});

test('Network failure does not trigger another submission', async () => {
  let calls = 0;

  const result = await submitStripeRefund({
    ...submission,
    fetchImpl: async () => {
      calls++;
      throw new Error('Synthetic network failure');
    },
  });

  assert.equal(calls, 1);
  assert.equal(result.outcome, 'outcome_unknown');
});

const recovery = {
  stripeSecretKey: submission.stripeSecretKey,
  requestId: submission.requestId,
  orderId: submission.orderId,
  paymentIntentId: submission.paymentIntentId,
  environment: submission.environment,
  amountCents: submission.amountCents,
};

function recoveryMock(
  payloads: unknown[],
  methods: string[]
): typeof fetch {
  let index = 0;

  return async (_url, options) => {
    methods.push(options?.method ?? 'GET');

    if (index >= payloads.length) {
      throw new Error('Unexpected recovery request');
    }

    return Response.json(payloads[index++]);
  };
}

function refundList(
  data: unknown[],
  has_more = false
) {
  return { object: 'list', data, has_more };
}

const recoveryCases = [
  {
    name: 'Stored refund ID recovered',
    storedId: refund.id,
    payloads: [intent, refund],
    expected: 'succeeded',
  },
  {
    name: 'Refund recovered by metadata',
    payloads: [intent, refundList([refund])],
    expected: 'succeeded',
  },
  {
    name: 'Pending refund remains pending',
    payloads: [
      intent,
      refundList([{ ...refund, status: 'pending' }]),
    ],
    expected: 'pending',
  },
  {
    name: 'Verified failed refund recovered',
    payloads: [
      intent,
      refundList([{ ...refund, status: 'failed' }]),
    ],
    expected: 'failed',
  },
  {
    name: 'Missing refund remains unresolved',
    payloads: [intent, refundList([])],
    expected: 'outcome_unknown',
  },
  {
    name: 'Duplicate matches rejected',
    payloads: [
      intent,
      refundList([
        refund,
        { ...refund, id: 're_duplicate' },
      ]),
    ],
    expected: 'outcome_unknown',
  },
  {
    name: 'Wrong environment rejected',
    payloads: [{ ...intent, livemode: true }],
    expected: 'outcome_unknown',
  },
  {
    name: 'Wrong order rejected',
    payloads: [{
      ...intent,
      metadata: {
        ...intent.metadata,
        target_id: 'other-order',
      },
    }],
    expected: 'outcome_unknown',
  },
  {
    name: 'Wrong stored refund ID rejected',
    storedId: 're_other',
    payloads: [intent, refund],
    expected: 'outcome_unknown',
  },
  {
    name: 'Wrong refund amount rejected',
    payloads: [
      intent,
      refundList([{ ...refund, amount: 201 }]),
    ],
    expected: 'outcome_unknown',
  },
  {
    name: 'Recovery after refundable balance exhausted',
    payloads: [
      {
        ...intent,
        latest_charge: {
          ...intent.latest_charge,
          amount_refunded: 599,
        },
      },
      refundList([refund]),
    ],
    expected: 'succeeded',
  },
  {
    name: 'Paginated recovery succeeds',
    payloads: [
      intent,
      refundList([{
        ...refund,
        id: 're_unrelated',
        metadata: {},
      }], true),
      refundList([refund]),
    ],
    expected: 'succeeded',
  },
  {
    name: 'Incomplete pagination remains unresolved',
    payloads: [
      intent,
      ...Array.from({ length: 5 }, (_, index) =>
        refundList([{
          ...refund,
          id: `re_page_${index}`,
          metadata: {},
        }], true)
      ),
    ],
    expected: 'outcome_unknown',
  },
];

for (const item of recoveryCases) {
  test(item.name, async () => {
    const methods: string[] = [];

    const result = await recoverStripeRefund({
      ...recovery,
      stripeRefundId: item.storedId,
      fetchImpl: recoveryMock(item.payloads, methods),
    });

    assert.equal(result.outcome, item.expected);
    assert.equal(methods.length, item.payloads.length);
    assert.ok(methods.every(method => method === 'GET'));
  });
}

test('Recovery network failure never submits a refund', async () => {
  const methods: string[] = [];

  const result = await recoverStripeRefund({
    ...recovery,
    fetchImpl: async (_url, options) => {
      methods.push(options?.method ?? 'GET');
      throw new Error('Synthetic network failure');
    },
  });

  assert.equal(result.outcome, 'outcome_unknown');
  assert.deepEqual(methods, ['GET']);
});

const commercialPayment = {
  ...payment,
  targetType: 'commercial_funding' as const,
  accountId: 'account-synthetic',
  orderId: 'funding-synthetic',
  orderTotalCents: 5200,
  refundAmountCents: 2000,
};

const commercialIntent = {
  ...intent,
  amount: 5200,
  amount_received: 5200,
  metadata: {
    target_type: 'commercial_funding',
    target_id: commercialPayment.orderId,
    account_id: commercialPayment.accountId,
    user_id: commercialPayment.userId,
    environment: 'test',
  },
  latest_charge: {
    ...intent.latest_charge,
    amount: 5200,
    amount_captured: 5200,
  },
};

const commercialSubmission = {
  ...submission,
  targetType: 'commercial_funding' as const,
  accountId: commercialPayment.accountId,
  orderId: commercialPayment.orderId,
  requestId: 'execution-synthetic',
  amountCents: 2000,
  idempotencyKey:
    'boulio-commercial-refund-execution-synthetic',
};

const commercialRefund = {
  ...refund,
  amount: 2000,
  metadata: {
    boulio_refund_request_id:
      commercialSubmission.requestId,
    target_type: 'commercial_funding',
    target_id: commercialPayment.orderId,
    account_id: commercialPayment.accountId,
    environment: 'test',
  },
};

test('Commercial payment identity verified', async () => {
  const result = await verifyStripeRefundPayment({
    ...commercialPayment,
    fetchImpl: mockResponse(commercialIntent),
  });

  assert.equal(result.ok, true);

  if (result.ok) {
    assert.equal(result.paidAmountCents, 5200);
    assert.equal(result.remainingAmountCents, 5200);
  }
});

for (const [field, value] of [
  ['account_id', 'wrong-account'],
  ['target_id', 'wrong-funding'],
  ['user_id', 'wrong-owner'],
  ['target_type', 'topup_order'],
  ['environment', 'live'],
]) {
  test(`Commercial payment rejects wrong ${field}`, async () => {
    const result = await verifyStripeRefundPayment({
      ...commercialPayment,
      fetchImpl: mockResponse({
        ...commercialIntent,
        metadata: {
          ...commercialIntent.metadata,
          [field]: value,
        },
      }),
    });

    assert.equal(result.ok, false);
  });
}

test('Commercial payment requires original gross amount', async () => {
  const result = await verifyStripeRefundPayment({
    ...commercialPayment,
    orderTotalCents: 5000,
    fetchImpl: mockResponse(commercialIntent),
  });

  assert.equal(result.ok, false);
});

test('Commercial payment rejects cross-environment intent', async () => {
  const result = await verifyStripeRefundPayment({
    ...commercialPayment,
    fetchImpl: mockResponse({
      ...commercialIntent,
      livemode: true,
    }),
  });

  assert.equal(result.ok, false);
});

test('Commercial refund submits once with correct identity', async () => {
  let calls = 0;

  const result = await submitStripeRefund({
    ...commercialSubmission,
    fetchImpl: async (url, options) => {
      calls++;

      assert.equal(options?.method, 'POST');
      assert.equal(
        new Headers(options?.headers).get('Idempotency-Key'),
        commercialSubmission.idempotencyKey
      );

      const body = new URLSearchParams(String(options?.body));

      assert.equal(body.get('amount'), '2000');
      assert.equal(
        body.get('payment_intent'),
        commercialSubmission.paymentIntentId
      );
      assert.equal(
        body.get('metadata[target_type]'),
        'commercial_funding'
      );
      assert.equal(
        body.get('metadata[target_id]'),
        commercialPayment.orderId
      );
      assert.equal(
        body.get('metadata[account_id]'),
        commercialPayment.accountId
      );
      assert.equal(
        body.get('metadata[boulio_refund_request_id]'),
        commercialSubmission.requestId
      );

      return new Response(JSON.stringify(commercialRefund));
    },
  });

  assert.equal(calls, 1);
  assert.equal(result.outcome, 'succeeded');
});

for (const [name, override] of [
  ['unauthorized submission', {
    submissionAuthorized: false,
  }],
  ['consumer idempotency prefix', {
    idempotencyKey:
      'boulio-topup-refund-execution-synthetic',
  }],
  ['missing account identity', {
    accountId: '',
  }],
] as const) {
  test(`Commercial refund rejects ${name}`, async () => {
    let calls = 0;

    const result = await submitStripeRefund({
      ...commercialSubmission,
      ...override,
      fetchImpl: async () => {
        calls++;
        throw new Error('Unexpected Stripe call');
      },
    });

    assert.equal(calls, 0);
    assert.equal(result.outcome, 'not_submitted');
  });
}

for (const [field, value] of [
  ['account_id', 'wrong-account'],
  ['target_id', 'wrong-funding'],
  ['target_type', 'topup_order'],
  ['boulio_refund_request_id', 'wrong-execution'],
  ['environment', 'live'],
]) {
  test(`Commercial refund rejects evidence with wrong ${field}`, async () => {
    const result = await submitStripeRefund({
      ...commercialSubmission,
      fetchImpl: mockResponse({
        ...commercialRefund,
        metadata: {
          ...commercialRefund.metadata,
          [field]: value,
        },
      }),
    });

    assert.equal(result.outcome, 'outcome_unknown');
  });
}

const commercialRecovery = {
  ...commercialSubmission,
  userId: commercialPayment.userId,
  orderTotalCents: commercialPayment.orderTotalCents,
};

test('Commercial recovery remains read-only after balance exhausted', async () => {
  const methods: string[] = [];

  const result = await recoverStripeRefund({
    ...commercialRecovery,
    stripeRefundId: commercialRefund.id,
    fetchImpl: async (url, options) => {
      methods.push(String(options?.method));

      const payload = String(url).includes('/payment_intents/')
        ? {
            ...commercialIntent,
            latest_charge: {
              ...commercialIntent.latest_charge,
              amount_refunded: 5200,
            },
          }
        : commercialRefund;

      return new Response(JSON.stringify(payload));
    },
  });

  assert.deepEqual(methods, ['GET', 'GET']);
  assert.equal(result.outcome, 'succeeded');
});

test('Commercial recovery locates refund by execution metadata', async () => {
  const methods: string[] = [];

  const result = await recoverStripeRefund({
    ...commercialRecovery,
    fetchImpl: async (url, options) => {
      methods.push(String(options?.method));

      const payload = String(url).includes('/payment_intents/')
        ? commercialIntent
        : {
            object: 'list',
            data: [commercialRefund],
            has_more: false,
          };

      return new Response(JSON.stringify(payload));
    },
  });

  assert.deepEqual(methods, ['GET', 'GET']);
  assert.equal(result.outcome, 'succeeded');
});

for (const [field, value] of [
  ['account_id', 'wrong-account'],
  ['user_id', 'wrong-owner'],
  ['target_type', 'topup_order'],
]) {
  test(`Commercial recovery rejects wrong ${field}`, async () => {
    let calls = 0;

    const result = await recoverStripeRefund({
      ...commercialRecovery,
      fetchImpl: async (url, options) => {
        calls++;
        assert.equal(options?.method, 'GET');

        return new Response(JSON.stringify({
          ...commercialIntent,
          metadata: {
            ...commercialIntent.metadata,
            [field]: value,
          },
        }));
      },
    });

    assert.equal(calls, 1);
    assert.equal(result.outcome, 'outcome_unknown');
  });
}
