import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const fundingId = '11111111-1111-4111-8111-111111111111';
const accountId = '22222222-2222-4222-8222-222222222222';
const userId = '33333333-3333-4333-8333-333333333333';
const ledgerId = '44444444-4444-4444-8444-444444444444';

const secret = 'whsec_synthetic_commercial_test';

let handler;
let expectedLivemode = false;
let rpcCalls = [];
let rpcFailure = false;
let rpcMalformed = false;

globalThis.Deno = {
  env: {
    get: (name) => ({
      SUPABASE_URL: 'https://db.example',
      SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
      STRIPE_WEBHOOK_SECRET: secret,
      STRIPE_SECRET_KEY: expectedLivemode
        ? 'sk_live_synthetic' : 'sk_test_synthetic',
      STRIPE_EXPECTED_LIVEMODE: String(expectedLivemode),
    })[name],
  },
  serve: (callback) => {
    handler = callback;
  },
};

globalThis.fetch = async (url, options) => {
  if (
    String(url).endsWith('/rpc/commercial_cancel_funding')
  ) {
    rpcCalls.push(JSON.parse(options.body));
    return Response.json(fundingId);
  }

  if (
    String(url).endsWith(
      '/rest/v1/rpc/commercial_confirm_funding'
    )
  ) {
    rpcCalls.push(JSON.parse(options.body));

    if (rpcFailure) {
      return Response.json({}, { status: 503 });
    }

    return Response.json(
      rpcMalformed ? {} : ledgerId
    );
  }

  throw new Error('Unexpected network request: ' + url);
};

await import(
  '../supabase/functions/stripe-webhook/index.ts'
);

function makeEvent() {
  return {
    id: 'evt_synthetic_commercial',
    type: 'payment_intent.succeeded',
    livemode: expectedLivemode,
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: 'pi_synthetic123',
        livemode: expectedLivemode,
        status: 'succeeded',
        amount: 10000,
        amount_received: 10000,
        currency: 'usd',
        metadata: {
          target_type: 'commercial_funding',
          target_id: fundingId,
          account_id: accountId,
          user_id: userId,
          environment: expectedLivemode ? 'live' : 'test',
        },
      },
    },
  };
}

async function send(event, signingSecret = secret) {
  const body = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);

  const signature = createHmac('sha256', signingSecret)
    .update(`${timestamp}.${body}`)
    .digest('hex');

  const response = await handler(
    new Request('https://boulio.example/stripe-webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature':
          `t=${timestamp},v1=${signature}`,
      },
      body,
    })
  );

  return {
    status: response.status,
    body: await response.json(),
  };
}

function reset(liveMode = false) {
  expectedLivemode = liveMode;
  rpcCalls = [];
  rpcFailure = false;
  rpcMalformed = false;
}

test('verified $100 funding reaches atomic confirmation', async () => {
  reset();

  const result = await send(makeEvent());

  assert.equal(result.status, 200);
  assert.equal(result.body.code, 'FUNDING_CREDIT_CONFIRMED');
  assert.equal(rpcCalls.length, 1);

  assert.deepEqual(rpcCalls[0], {
    p_funding_id: fundingId,
    p_user_id: userId,
    p_account_id: accountId,
    p_payment_intent_id: 'pi_synthetic123',
    p_amount_cents: 10000,
    p_currency: 'usd',
    p_environment: 'test',
  });
});

test('invalid signature cannot reach database', async () => {
  reset();

  const result = await send(makeEvent(), 'incorrect-secret');

  assert.equal(result.status, 400);
  assert.equal(rpcCalls.length, 0);
});

test('live event rejected by test webhook', async () => {
  reset();

  const event = makeEvent();
  event.livemode = true;

  assert.equal((await send(event)).status, 400);
  assert.equal(rpcCalls.length, 0);
});

test('incorrect metadata environment rejected', async () => {
  reset();

  const event = makeEvent();
  event.data.object.metadata.environment = 'live';

  assert.equal((await send(event)).status, 400);
  assert.equal(rpcCalls.length, 0);
});

test('incorrect amount received rejected', async () => {
  reset();

  const event = makeEvent();
  event.data.object.amount_received = 9999;

  assert.equal((await send(event)).status, 400);
  assert.equal(rpcCalls.length, 0);
});

test('incorrect currency rejected', async () => {
  reset();

  const event = makeEvent();
  event.data.object.currency = 'eur';

  assert.equal((await send(event)).status, 400);
  assert.equal(rpcCalls.length, 0);
});

test('missing funding identity rejected', async () => {
  reset();

  const event = makeEvent();
  delete event.data.object.metadata.target_id;

  assert.equal((await send(event)).status, 400);
  assert.equal(rpcCalls.length, 0);
});

test('unsuccessful payment cannot create credit', async () => {
  reset();

  const event = makeEvent();
  event.data.object.status = 'processing';

  assert.equal((await send(event)).status, 400);
  assert.equal(rpcCalls.length, 0);
});

test('duplicate delivery uses identical confirmation arguments', async () => {
  reset();

  const event = makeEvent();

  assert.equal((await send(event)).status, 200);
  assert.equal((await send(event)).status, 200);

  assert.equal(rpcCalls.length, 2);
  assert.deepEqual(rpcCalls[0], rpcCalls[1]);
});

test('database failure produces retryable response', async () => {
  reset();
  rpcFailure = true;

  const result = await send(makeEvent());

  assert.equal(result.status, 503);
  assert.equal(
    result.body.code,
    'FUNDING_CONFIRMATION_UNAVAILABLE'
  );
});

test('malformed database response is not acknowledged', async () => {
  reset();
  rpcMalformed = true;

  const result = await send(makeEvent());

  assert.equal(result.status, 503);
});

test('failed payment acknowledged without wallet credit', async () => {
  reset();

  const event = makeEvent();
  event.type = 'payment_intent.payment_failed';

  const result = await send(event);

  assert.equal(result.status, 200);
  assert.equal(result.body.code, 'FUNDING_NOT_CREDITED');
  assert.equal(rpcCalls.length, 0);
});



test('live funding reaches environment-aware confirmation', async () => {
  reset(true);

  const result = await send(makeEvent());

  assert.equal(result.status, 200);
  assert.equal(result.body.code, 'FUNDING_CREDIT_CONFIRMED');
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].p_environment, 'live');
});

for (const environment of ['test', 'live']) {
test(`${environment}: commercial refund reconciliation`, async () => {
  reset(environment === 'live');

  const originalFetch = globalThis.fetch;
  const refundCalls = [];
  let fundingEnvironment = environment;

  globalThis.fetch = async (url, options) => {
    const address = String(url);

    if (address.includes('/commercial_credit_fundings?')) {
      assert.equal(
        new URL(address).searchParams.get('stripe_payment_intent_id'),
        'eq.pi_synthetic123'
      );

      return Response.json([{
        id: fundingId,
        stripe_environment: fundingEnvironment,
      }]);
    }

    if (address.endsWith('/rpc/commercial_apply_funding_refund')) {
      refundCalls.push(JSON.parse(options.body));
      return Response.json(ledgerId);
    }

    return originalFetch(url, options);
  };

  try {
    const event = makeEvent();
    event.type = 'refund.created';
    event.data.object = {
      id: 're_synthetic123',
      payment_intent: 'pi_synthetic123',
      status: 'succeeded',
      amount: 2500,
      currency: 'usd',
      livemode: environment === 'live',
      metadata: {},
    };

    const result = await send(event);

    assert.equal(result.status, 200);
    assert.equal(
      result.body.code,
      'COMMERCIAL_REFUND_RECONCILED'
    );

    assert.equal(refundCalls.length, 1);

    assert.deepEqual(refundCalls[0], {
      p_funding_id: fundingId,
      p_refund_id: 're_synthetic123',
      p_event_id: event.id,
      p_payment_intent_id: 'pi_synthetic123',
      p_amount_cents: 2500,
      p_currency: 'usd',
      p_environment: environment,
    });

    // Repeated delivery must preserve refund identity.

    assert.equal((await send(event)).status, 200);
    assert.deepEqual(refundCalls[0], refundCalls[1]);

    // Conflicting metadata must not cause a reversal.

    event.data.object.metadata = {
      target_type: 'topup_order',
      target_id: fundingId,
    };

    assert.equal((await send(event)).status, 503);
    assert.equal(refundCalls.length, 2);

    event.data.object.metadata = {
      environment: environment === 'live' ? 'test' : 'live',
    };

    assert.equal((await send(event)).status, 503);
    assert.equal(refundCalls.length, 2);

    event.data.object.metadata = {};
    fundingEnvironment = environment === 'live' ? 'test' : 'live';

    assert.equal((await send(event)).status, 503);
    assert.equal(refundCalls.length, 2);

  } finally {
    globalThis.fetch = originalFetch;
  }
});


test(`${environment}: commercial dispute lifecycle`, async () => {
  reset(environment === 'live');

  const originalFetch = globalThis.fetch;
  const disputeCalls = [];

  let stripeStatus = 'needs_response';
  let reconciliationStatus = 'pending';
  let savedStatus = 'open';
  let verificationFails = false;
  let databaseFails = false;
  let fundingExists = true;
  let consumerExists = false;
  let chargeLookups = 0;
  let verificationCalls = 0;

  globalThis.fetch = async (url, options) => {
    const address = String(url);

    if (address.includes('/commercial_credit_fundings?')) {
      return Response.json(fundingExists ? [{
        id: fundingId,
        stripe_environment: environment,
      }] : []);
    }

    if (address.includes('/rest/v1/topup_orders?')) {
      return Response.json(
        consumerExists ? [{ id: fundingId }] : []
      );
    }

    if (address.endsWith('/v1/charges/ch_synthetic123')) {
      chargeLookups++;

      assert.equal(options?.method ?? 'GET', 'GET');
      assert.equal(
        new Headers(options.headers).get('Authorization'),
        `Bearer sk_${environment}_synthetic`
      );

      return Response.json({
        id: 'ch_synthetic123',
        livemode: environment === 'live',
        payment_intent: 'pi_synthetic123',
      });
    }

    if (address.endsWith('/v1/disputes/dp_synthetic123')) {
      verificationCalls++;

      assert.equal(options?.method ?? 'GET', 'GET');
      assert.equal(
        new Headers(options.headers).get('Authorization'),
        `Bearer sk_${environment}_synthetic`
      );

      if (verificationFails) {
        return Response.json({}, { status: 503 });
      }

      return Response.json({
        id: 'dp_synthetic123',
        livemode: environment === 'live',
        currency: 'usd',
        amount: 10000,
        payment_intent: 'pi_synthetic123',
        status: stripeStatus,
      });
    }

    if (address.endsWith(
      '/rpc/commercial_reconcile_funding_dispute'
    )) {
      disputeCalls.push(JSON.parse(options.body));

      if (databaseFails) {
        return Response.json({}, { status: 503 });
      }

      return Response.json(ledgerId);
    }

    if (address.includes('/commercial_funding_disputes?')) {
      return Response.json([{
        status: savedStatus,
        reconciliation_status: reconciliationStatus,
      }]);
    }

    return originalFetch(url, options);
  };

  try {
    const event = makeEvent();

    event.type = 'charge.dispute.created';

    event.data.object = {
      id: 'dp_synthetic123',
      payment_intent: 'pi_synthetic123',
      charge: 'ch_synthetic123',
      amount: 10000,
      currency: 'usd',
      livemode: environment === 'live',
      status: 'needs_response',
      metadata: {},
    };

    let result = await send(event);

    assert.equal(result.status, 200);
    assert.equal(
      result.body.code,
      'COMMERCIAL_DISPUTE_RESTRICTED'
    );
    assert.equal(disputeCalls.at(-1).p_status, 'open');
    assert.equal(disputeCalls.at(-1).p_environment, environment);

    console.log('PASS: metadata-free dispute restricts spending');

    const firstCall = disputeCalls.at(-1);

    assert.equal((await send(event)).status, 200);
    assert.deepEqual(disputeCalls.at(-1), firstCall);

    console.log('PASS: duplicate dispute preserves identity');

    delete event.data.object.payment_intent;

    assert.equal((await send(event)).status, 200);
    assert.equal(chargeLookups, 1);

    console.log('PASS: charge-only dispute resolves PaymentIntent');

    event.data.object.payment_intent = 'pi_synthetic123';

    stripeStatus = 'won';
    savedStatus = 'won';
    reconciliationStatus = 'reconciled';

    result = await send(event);

    assert.equal(result.status, 200);
    assert.equal(
      result.body.code,
      'COMMERCIAL_DISPUTE_RECONCILED'
    );
    assert.equal(disputeCalls.at(-1).p_status, 'won');

    console.log('PASS: current Stripe evidence overrides stale snapshot');

    stripeStatus = 'lost';
    savedStatus = 'lost';

    result = await send(event);

    assert.equal(result.status, 200);
    assert.equal(disputeCalls.at(-1).p_status, 'lost');

    console.log('PASS: lost dispute reaches reversal reconciliation');

    reconciliationStatus = 'pending';

    result = await send(event);

    assert.equal(result.status, 503);
    assert.equal(
      result.body.code,
      'COMMERCIAL_DISPUTE_REVIEW_REQUIRED'
    );

    console.log('PASS: unresolved loss remains retryable');

    databaseFails = true;

    result = await send(event);

    assert.equal(result.status, 503);

    console.log('PASS: database failure remains retryable');

    databaseFails = false;
    verificationFails = true;

    const previousCalls = disputeCalls.length;

    result = await send(event);

    assert.equal(result.status, 503);
    assert.equal(disputeCalls.length, previousCalls);

    console.log('PASS: unavailable Stripe evidence prevents reversal');

    verificationFails = false;
    stripeStatus = 'unknown_status';

    result = await send(event);

    assert.equal(result.status, 503);
    assert.equal(disputeCalls.length, previousCalls);

    console.log('PASS: unknown dispute status fails closed');

    fundingExists = false;
    consumerExists = true;

    const previousVerifications = verificationCalls;

    result = await send(event);

    assert.equal(result.status, 200);
    assert.equal(result.body.code, 'IGNORED');
    assert.equal(disputeCalls.length, previousCalls);
    assert.equal(verificationCalls, previousVerifications);

    console.log('PASS: consumer dispute avoids commercial reversal');

    consumerExists = false;

    result = await send(event);

    assert.equal(result.status, 503);
    assert.equal(disputeCalls.length, previousCalls);

    console.log('PASS: unresolved payment identity remains retryable');

    console.log('COMMERCIAL_DISPUTE_WEBHOOK_CHECKS: 11/11 PASSED');

  } finally {
    globalThis.fetch = originalFetch;
  }
});

test(`${environment}: funding cancellation reconciliation`, async () => {
  reset(environment === 'live');

  const event = makeEvent();

  event.type = 'payment_intent.canceled';
  event.data.object.status = 'canceled';
  event.data.object.amount_received = 0;

  const result = await send(event);

  assert.equal(result.status, 200);
  assert.equal(result.body.code, 'FUNDING_CANCELED');
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].p_environment, environment);
});

test(`${environment}: consumer refund routing preserved`, async () => {
  reset(environment === 'live');

  const originalFetch = globalThis.fetch;
  const consumerCalls = [];

  globalThis.fetch = async (url, options) => {
    const address = String(url);

    if (address.includes('/commercial_credit_fundings?')) {
      return Response.json([]);
    }

    if (address.includes('/rest/v1/topup_orders?')) {
      return Response.json([{ id: accountId }]);
    }

    if (address.endsWith('/rpc/apply_or_queue_topup_stripe_refund')) {
      consumerCalls.push(JSON.parse(options.body));

      return Response.json({
        result: 'applied',
        order_id: accountId,
      });
    }

    return originalFetch(url, options);
  };

  try {
    const event = makeEvent();

    event.type = 'refund.created';

    event.data.object = {
      id: 're_consumer123',
      payment_intent: 'pi_synthetic123',
      status: 'succeeded',
      amount: 2500,
      currency: 'usd',
      livemode: environment === 'live',
      metadata: {},
    };

    const result = await send(event);

    assert.equal(result.status, 200);
    assert.equal(result.body.code, 'APPLIED');
    assert.equal(consumerCalls.length, 1);
    assert.equal(consumerCalls[0].p_order_id, accountId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

}
