import assert from 'node:assert/strict';
import {
  prepareCommercialFundingPayment
} from '../supabase/functions/_shared/commercialFundingPayment.ts';

const fundingId = '11111111-1111-4111-8111-111111111111';
const accountId = '22222222-2222-4222-8222-222222222222';
const userId = '33333333-3333-4333-8333-333333333333';

const input = {
  baseUrl: 'https://sandbox.invalid',
  serviceRoleKey: 'synthetic-service-key',
  stripeSecretKey: 'sk_test_synthetic',
  environment: 'test' as const,
  fundingId,
  userId,
};

const originalFetch = globalThis.fetch;

const funding = {
  id: fundingId,
  account_id: accountId,
  created_by: userId,
  credit_cents: 10000,
  fee_cents: 0,
  total_cents: 10000,
  currency: 'USD',
  status: 'pending',
  stripe_environment: 'test',
  stripe_payment_intent_id: null as string | null,
  created_at: new Date().toISOString(),
};

const intent = {
  id: 'pi_synthetic123',
  amount: 10000,
  currency: 'usd',
  livemode: false,
  status: 'requires_payment_method',
  client_secret: 'pi_synthetic123_secret_test',
  metadata: {
    target_type: 'commercial_funding',
    target_id: fundingId,
    account_id: accountId,
    user_id: userId,
    environment: 'test',
  },
};

let stripeCalls = 0;
let bindingCalls = 0;
let stripeCreates = 0;
let checks = 0;
let denyOwner = false;
let bindingFails = false;

let expectedEnvironment: 'test' | 'live' = 'test';

let authorizationResults:
  (boolean | 'unavailable' | 'invalid')[] = [];

function pass(label: string) {
  checks++;
  console.log('PASS:', label);
}

globalThis.fetch = async (url, options) => {
  const address = String(url);

  if (address.includes('/commercial_credit_fundings?')) {
    return Response.json([funding]);
  }

  if (address.includes('/commercial_memberships?')) {
    return Response.json(denyOwner ? [] : [{ id: userId }]);
  }

  if (address.includes('/commercial_accounts?')) {
    return Response.json([{ id: accountId }]);
  }

  if (address.includes('api.stripe.com/v1/payment_intents')) {
    stripeCalls++;

    if (options?.method === 'POST') {
      stripeCreates++;

      const params = new URLSearchParams(String(options.body));
      const headers = new Headers(options.headers);

      assert.equal(params.get('amount'), '10000');
      assert.equal(params.get('currency'), 'usd');

      assert.equal(
        params.get('metadata[environment]'),
        expectedEnvironment
      );

      assert.equal(
        headers.get('Authorization'),
        `Bearer sk_${expectedEnvironment}_synthetic`
      );
      assert.equal(params.get('metadata[target_type]'), 'commercial_funding');
      assert.equal(params.get('metadata[target_id]'), fundingId);
      assert.equal(
        headers.get('Idempotency-Key'),
        `commercial-funding-v1-${fundingId}`
      );
    }

    return Response.json(intent);
  }

  if (address.includes(
    '/rpc/commercial_funding_payment_authorized'
  )) {
    const payload = JSON.parse(String(options?.body));

    assert.equal(options?.method, 'POST');
    assert.equal(payload.p_environment, expectedEnvironment);

    const authorization = authorizationResults.shift() ?? true;

    if (authorization === 'unavailable') {
      return Response.json({}, { status: 503 });
    }

    if (authorization === 'invalid') {
      return Response.json({ authorized: true });
    }

    return Response.json(authorization);
  }

  if (address.includes('/rpc/commercial_bind_funding_intent')) {
    bindingCalls++;

    if (bindingFails) {
      return Response.json({}, { status: 503 });
    }

    funding.stripe_payment_intent_id = intent.id;
    return Response.json(fundingId);
  }

  throw new Error('Unexpected request: ' + address);
};

async function main() {
try {
  let result = await prepareCommercialFundingPayment(input);

  assert.equal(result.body.code, 'FUNDING_PAYMENT_READY');
  assert.equal(stripeCreates, 1);
  assert.equal(bindingCalls, 1);
  pass('server-controlled $100 PaymentIntent created and bound');

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.body.code, 'FUNDING_PAYMENT_READY');
  assert.equal(stripeCreates, 1);
  assert.equal(stripeCalls, 2);
  pass('existing PaymentIntent reused');

  result = await prepareCommercialFundingPayment({
    ...input,
    environment: 'live',
  });

  assert.equal(result.httpStatus, 403);
  assert.equal(stripeCalls, 2);
  pass('live environment with test credentials rejected');

  denyOwner = true;

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.httpStatus, 403);
  assert.equal(stripeCalls, 2);
  pass('unauthorized owner cannot reach Stripe');

  denyOwner = false;
  intent.amount = 9999;

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.body.code, 'FUNDING_PAYMENT_MISMATCH');
  assert.equal('client_secret' in result.body, false);
  pass('incorrect Stripe amount rejected');

  intent.amount = 10000;
  intent.currency = 'eur';

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.body.code, 'FUNDING_PAYMENT_MISMATCH');
  pass('incorrect currency rejected');

  intent.currency = 'usd';
  intent.livemode = true;

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.body.code, 'FUNDING_PAYMENT_MISMATCH');
  pass('incorrect Stripe environment rejected');

  intent.livemode = false;
  intent.metadata.account_id = fundingId;

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.body.code, 'FUNDING_PAYMENT_MISMATCH');
  pass('incorrect account metadata rejected');

  intent.metadata.account_id = accountId;
  bindingFails = true;

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.httpStatus, 503);
  assert.equal('client_secret' in result.body, false);
  pass('failed database binding cannot expose client secret');

  bindingFails = false;
  intent.status = 'succeeded';

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.body.code, 'FUNDING_PAYMENT_PROCESSING');
  assert.equal('client_secret' in result.body, false);
  pass('successful payment awaits ledger confirmation');

  funding.status = 'credited';
  const previousCalls = stripeCalls;

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.body.code, 'FUNDING_ALREADY_CREDITED');
  assert.equal(stripeCalls, previousCalls);
  pass('credited funding cannot initiate another payment');

  funding.status = 'pending';
  funding.stripe_payment_intent_id = null;
  funding.created_at = new Date(
    Date.now() - 24 * 60 * 60 * 1000
  ).toISOString();

  result = await prepareCommercialFundingPayment(input);

  assert.equal(result.body.code, 'FUNDING_RECONCILIATION_REQUIRED');
  assert.equal(stripeCalls, previousCalls);
  pass('expired unbound funding cannot create another PaymentIntent');

  funding.created_at = new Date().toISOString();
  funding.stripe_payment_intent_id = null;
  intent.status = 'requires_payment_method';

  const liveInput = {
    ...input,
    environment: 'live' as const,
    stripeSecretKey: 'sk_live_synthetic',
  };

  const beforeStripe = stripeCalls;
  const beforeCreates = stripeCreates;

  result = await prepareCommercialFundingPayment(liveInput);

  assert.equal(result.body.code, 'INVALID_FUNDING_RECORD');
  assert.equal(stripeCalls, beforeStripe);

  pass('live payment cannot use sandbox funding record');

  expectedEnvironment = 'live';
  funding.stripe_environment = 'live';
  intent.livemode = true;
  intent.metadata.environment = 'live';

  authorizationResults = [false];

  result = await prepareCommercialFundingPayment(liveInput);

  assert.equal(result.httpStatus, 403);
  assert.equal(
    result.body.code,
    'COMMERCIAL_FUNDING_NOT_ENABLED'
  );
  assert.equal(stripeCalls, beforeStripe);
  assert.equal(stripeCreates, beforeCreates);

  pass('disabled live funding cannot create PaymentIntent');

  authorizationResults = ['unavailable'];

  result = await prepareCommercialFundingPayment(liveInput);

  assert.equal(result.httpStatus, 503);
  assert.equal(stripeCalls, beforeStripe);

  pass('unavailable authorization fails closed');

  authorizationResults = ['invalid'];

  result = await prepareCommercialFundingPayment(liveInput);

  assert.equal(result.httpStatus, 503);
  assert.equal(stripeCalls, beforeStripe);

  pass('invalid authorization response fails closed');

  authorizationResults = [true, true];

  result = await prepareCommercialFundingPayment(liveInput);

  assert.equal(result.body.code, 'FUNDING_PAYMENT_READY');
  assert.equal(stripeCreates, beforeCreates + 1);
  assert.equal(authorizationResults.length, 0);

  pass('authorized synthetic live payment uses correct environment');

  authorizationResults = [false];

  result = await prepareCommercialFundingPayment(liveInput);

  assert.equal(result.httpStatus, 403);
  assert.equal('client_secret' in result.body, false);
  assert.equal(stripeCreates, beforeCreates + 1);

  pass('shutdown withholds existing unpaid intent client secret');

  for (const status of ['processing', 'succeeded']) {
    intent.status = status;
    authorizationResults = [false];

    result = await prepareCommercialFundingPayment(liveInput);

    assert.equal(result.body.code, 'FUNDING_PAYMENT_PROCESSING');
    assert.equal('client_secret' in result.body, false);
    assert.equal(stripeCreates, beforeCreates + 1);
    assert.equal(authorizationResults.length, 1);
  }

  pass('existing financial obligations recover during shutdown');

  funding.stripe_payment_intent_id = null;
  intent.status = 'requires_payment_method';

  authorizationResults = [true, false];

  result = await prepareCommercialFundingPayment(liveInput);

  assert.equal(result.httpStatus, 403);
  assert.equal('client_secret' in result.body, false);
  assert.equal(stripeCreates, beforeCreates + 2);
  assert.equal(funding.stripe_payment_intent_id, intent.id);
  assert.equal(authorizationResults.length, 0);

  pass('shutdown between creation and response withholds client secret');

  authorizationResults = [true, true];

  result = await prepareCommercialFundingPayment({
    ...liveInput,
    stripeSecretKey: 'rk_live_synthetic',
  });
  assert.equal(result.body.code, 'FUNDING_PAYMENT_READY');
  pass('restricted live key accepted in live environment');

  const callsBeforeMismatch = stripeCalls;

  result = await prepareCommercialFundingPayment({
    ...liveInput,
    stripeSecretKey: 'rk_test_synthetic',
  });
  assert.equal(result.httpStatus, 403);
  assert.equal(result.body.code, 'COMMERCIAL_FUNDING_NOT_ENABLED');
  assert.equal(stripeCalls, callsBeforeMismatch);
  pass('restricted test key rejected in live environment');

  result = await prepareCommercialFundingPayment({
    ...input,
    stripeSecretKey: 'rk_live_synthetic',
  });
  assert.equal(result.httpStatus, 403);
  assert.equal(result.body.code, 'COMMERCIAL_FUNDING_NOT_ENABLED');
  assert.equal(stripeCalls, callsBeforeMismatch);
  pass('restricted live key rejected in test environment');

  expectedEnvironment = 'test';
  funding.stripe_environment = 'test';
  intent.livemode = false;
  intent.metadata.environment = 'test';
  authorizationResults = [true, true];

  result = await prepareCommercialFundingPayment({
    ...input,
    stripeSecretKey: 'rk_test_synthetic',
  });
  assert.equal(result.body.code, 'FUNDING_PAYMENT_READY');
  pass('restricted test key accepted in test environment');

  assert.equal(checks, 24);
  console.log(`COMMERCIAL_PAYMENT_TESTS: ${checks}/24 PASSED`);
} finally {
  globalThis.fetch = originalFetch;
}

}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
