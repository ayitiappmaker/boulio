import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const orderId = '33333333-3333-4333-8333-333333333333';
const ownerId = '11111111-1111-4111-8111-111111111111';
const secret = 'pi_test_synthetic_secret_example';
const stripeCalls = [];
let handler;
let fetcher = async () => { throw new Error('unexpected network request'); };
globalThis.Deno = {
  env: { get: (name) => ({
    SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
    STRIPE_SECRET_KEY: 'sk_test_synthetic', STRIPE_EXPECTED_LIVEMODE: 'false',
  })[name] },
  serve: (callback) => { handler = callback; },
};
globalThis.fetch = (...args) => fetcher(...args);
await import('../supabase/functions/create-payment/index.ts');
const post = (body, authorization) => handler(new Request('https://boulio.example/create-payment', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
  body: JSON.stringify(body),
}));
const topup = { target_type: 'topup_order', target_id: orderId, amount_usd: '0.01' };
const json = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });

test('unauthenticated top-up request is rejected before order or Stripe access', async () => {
  fetcher = async () => { throw new Error('unexpected network request'); };
  const response = await post(topup);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'UNAUTHENTICATED');
});

test('data-request and unknown targets are rejected before lookup or Stripe access', async () => {
  fetcher = async () => { throw new Error('unexpected network request'); };
  for (const target_type of ['data_request', 'other']) {
    const response = await post({ target_type, target_id: 'synthetic' });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'PAYMENT_TARGET_DISABLED');
  }
});

test('order ownership denial cannot reach Stripe', async () => {
  let claims = 0;
  fetcher = async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return json({ id: ownerId });
    if (url.endsWith('/rest/v1/rpc/claim_topup_checkout')) {
      claims++;
      assert.equal(JSON.parse(init.body).p_user_id, ownerId);
      return json({ result: 'forbidden' });
    }
    throw new Error('Stripe or unexpected request must not run');
  };
  const response = await post(topup, 'Bearer synthetic-customer-token');
  assert.equal(claims, 1);
  assert.notEqual((await response.json()).code, 'PAYMENT_INTENT_CREATED');
});

test('stored order amount and server idempotency key govern synthetic Stripe request', async () => {
  stripeCalls.length = 0;
  fetcher = async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return json({ id: ownerId });
    if (url.endsWith('/rest/v1/rpc/claim_topup_checkout')) return json({
      result: 'create', order_id: orderId, total_usd: '5.99', product_name: 'Digicel Airtime $5',
      idempotency_key: 'boulio_topup_synthetic_1',
    });
    if (url === 'https://api.stripe.com/v1/payment_intents') {
      stripeCalls.push({ amount: new URLSearchParams(init.body).get('amount'), key: init.headers['Idempotency-Key'] });
      return json({ id: 'pi_test_synthetic', status: 'requires_payment_method', amount: 599,
        amount_received: 0, currency: 'usd', client_secret: secret, livemode: false,
        metadata: { target_type: 'topup_order', target_id: orderId, user_id: ownerId, environment: 'test' } });
    }
    if (url.endsWith('/rest/v1/rpc/save_topup_payment_intent')) return json({ result: 'saved', payment_intent_id: 'pi_test_synthetic' });
    throw new Error('unexpected network request');
  };
  const response = await post(topup, 'Bearer synthetic-customer-token');
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.code, 'PAYMENT_INTENT_CREATED');
  assert.deepEqual(stripeCalls, [{ amount: '599', key: 'boulio_topup_synthetic_1' }]);
});

test('payment route is exact, limited to 60/min, and leaves the generic route distinct', () => {
  const envoy = readFileSync('deploy/self-hosted/envoy/envoy.template.yaml', 'utf8');
  const payment = envoy.slice(envoy.indexOf('                        - name: create-payment\n'), envoy.indexOf('                        - name: functions-v1-all\n'));
  assert.match(payment, /path: \/functions\/v1\/create-payment\n/);
  assert.match(payment, /prefix_rewrite: \/create-payment\n/);
  assert.match(payment, /stat_prefix: create_payment_rate_limit/);
  assert.match(payment, /max_tokens: 60\s+tokens_per_fill: 60\s+fill_interval: 60s/);
  assert.match(payment, /filter_enabled:[\s\S]*?numerator: 100[\s\S]*?filter_enforced:[\s\S]*?numerator: 100/);
  assert.doesNotMatch(envoy.slice(envoy.indexOf('                        - name: functions-v1-all\n'), envoy.indexOf('                        - name: not-found\n')), /local_ratelimit/);
});
