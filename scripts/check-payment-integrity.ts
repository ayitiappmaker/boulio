import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHECKOUT_IDEMPOTENCY_RETRY_HOURS,
  STRIPE_WEBHOOK_TOLERANCE_SECONDS,
  acknowledgeTopupPayment,
  buildStripePaymentIntentParams,
  confirmationResponse,
  evaluateTopupCheckoutCompleted,
  evaluateTopupPaymentIntentSucceeded,
  prepareTopupPayment,
  signStripePayload,
  usdToCents,
  verifyStripeSignature,
  type CheckoutClaim,
  type PaymentIntentSnapshot,
  type PaymentPreparation,
  type StripeCheckoutRequest,
  type StripeSessionSnapshot,
} from '../supabase/functions/_shared/paymentIntegrity.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ownerId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const orderId = '33333333-3333-4333-8333-333333333333';
const missingOrderId = '44444444-4444-4444-8444-444444444444';
const container = 'boulio-payment-integrity-pg';

let failed = 0;

function check(name: string, condition: boolean) {
  if (!condition) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

const webhookSource = readFileSync(join(root, 'supabase/functions/stripe-webhook/index.ts'), 'utf8');
const paymentSource = readFileSync(join(root, 'supabase/functions/create-payment/index.ts'), 'utf8');
const migrationSource = readFileSync(join(root, 'supabase/migrations/20261209_000013_boulio_checkout_integrity.sql'), 'utf8');
const reconciliationSource = readFileSync(join(root, 'supabase/migrations/20261209_000014_boulio_checkout_reconciliation.sql'), 'utf8');
const intentSource = readFileSync(join(root, 'supabase/migrations/20261209_000015_boulio_payment_intent_integrity.sql'), 'utf8');
const fulfillmentSource = readFileSync(join(root, 'supabase/functions/fulfill-topup/index.ts'), 'utf8');

const params = buildStripePaymentIntentParams({
  amountCents: usdToCents('5.99') ?? 0,
  orderId,
  userId: ownerId,
  environment: 'test',
});

check('5.99 USD is 599 cents', usdToCents('5.99') === 599 && usdToCents(5.99) === 599);
check('supplier prices are not the checkout amount', usdToCents('4.63') === 463 && usdToCents('5.15') === 515);
check('non-cent amounts are rejected', usdToCents('5.989') === null && usdToCents('5.9') === null);
check(
  'payment intent params use the server total',
  params.get('amount') === '599' &&
    params.get('currency') === 'usd' &&
    params.get('capture_method') === 'automatic' &&
    params.get('payment_method_types[0]') === 'card' &&
    params.get('metadata[target_id]') === orderId &&
    params.get('metadata[user_id]') === ownerId &&
    params.get('metadata[environment]') === 'test'
);

const validDecision = evaluateTopupCheckoutCompleted({
  paymentStatus: 'paid',
  metadata: {
    target_type: 'topup_order',
    target_id: orderId,
    user_id: ownerId,
    environment: 'test',
  },
  sessionId: 'cs_test_599',
  paymentIntentId: 'pi_test_599',
  amountTotal: 599,
  currency: 'usd',
  expectedCents: 599,
  environment: 'test',
});
check('valid 5.99 payment is ready to confirm', validDecision.confirm && validDecision.amountCents === 599 && validDecision.sessionId === 'cs_test_599');
check(
  'incorrect amount is rejected before fulfillment',
  !evaluateTopupCheckoutCompleted({ ...validEvent(), amountTotal: 598 }).confirm &&
    evaluateTopupCheckoutCompleted({ ...validEvent(), amountTotal: 598 }).code === 'PAYMENT_REJECTED'
);
check(
  'incorrect currency is rejected',
  !evaluateTopupCheckoutCompleted({ ...validEvent(), currency: 'eur' }).confirm
);
check(
  'incorrect order identity is rejected',
  !evaluateTopupCheckoutCompleted({ ...validEvent(), metadata: { ...validEvent().metadata, target_id: 'order-5' } }).confirm
);
check(
  'missing session identity is rejected',
  !evaluateTopupCheckoutCompleted({ ...validEvent(), sessionId: ' ' }).confirm
);
check('unpaid session is not confirmed', !evaluateTopupCheckoutCompleted({ ...validEvent(), paymentStatus: 'unpaid' }).confirm);
check('amount mismatch response does not record payment', confirmationResponse('amount_mismatch').code === 'PAYMENT_REJECTED');
check('duplicate confirmation response is idempotent', confirmationResponse('already_processed').code === 'ALREADY_PROCESSED');

const secret = 'whsec_test_integrity';
const body = JSON.stringify({ id: 'evt_test', type: 'checkout.session.completed', livemode: false });
const nowSeconds = Math.floor(Date.now() / 1000);
const signature = await signStripePayload(body, secret, nowSeconds);
const currentSignature = await verifyStripeSignature(body, signature, secret, nowSeconds);
const wrongSignature = await verifyStripeSignature(body, signature, 'whsec_other', nowSeconds);
const staleSignature = await verifyStripeSignature(body, await signStripePayload(body, secret, nowSeconds - 301), secret, nowSeconds);
const futureSignature = await verifyStripeSignature(body, await signStripePayload(body, secret, nowSeconds + 301), secret, nowSeconds);
const malformedSignature = await verifyStripeSignature(body, 't=not-a-time,v1=abc', secret, nowSeconds);
const missingTimestamp = await verifyStripeSignature(body, 'v1=abc', secret, nowSeconds);
const boundarySignature = await verifyStripeSignature(body, await signStripePayload(body, secret, nowSeconds - 300), secret, nowSeconds);
check('valid current webhook signature passes', currentSignature.ok);
check('invalid webhook signature fails', !wrongSignature.ok && wrongSignature.code === 'INVALID_SIGNATURE');
check('correctly signed stale webhook is rejected', !staleSignature.ok && staleSignature.code === 'SIGNATURE_TIMESTAMP_INVALID');
check('future-dated webhook timestamp is rejected', !futureSignature.ok && futureSignature.code === 'SIGNATURE_TIMESTAMP_INVALID');
check('malformed webhook timestamp is rejected', !malformedSignature.ok && malformedSignature.code === 'SIGNATURE_TIMESTAMP_INVALID');
check('missing webhook timestamp is rejected', !missingTimestamp.ok && missingTimestamp.code === 'SIGNATURE_TIMESTAMP_INVALID');
check('signature at the five-minute boundary is accepted', boundarySignature.ok);
check('temporary database failure is not acknowledged', acknowledgeTopupPayment(null).httpStatus === 500 && acknowledgeTopupPayment(null).code === 'PAYMENT_NOT_RECORDED');
check('duplicate payment acknowledgement stays successful', acknowledgeTopupPayment({ result: 'already_processed' }).httpStatus === 200);
check('livemode mismatch stays a webhook rejection', webhookSource.includes("code: 'STRIPE_MODE_MISMATCH'"));
check(
  'top-up payment is confirmed only through the database function',
  webhookSource.includes("callRpc<{") &&
    webhookSource.includes("'confirm_topup_payment'") &&
    !webhookSource.includes('function updateTopUpOrder')
);
check('webhook does not patch a top-up order directly', !webhookSource.includes('function updateTopUpOrder'));
check(
  'webhook confirms payment without claiming fulfillment or calling the supplier',
  webhookSource.includes('confirm_topup_payment') &&
    webhookSource.includes('Durable fulfillment intent is enqueued inside confirm_topup_payment') &&
    !webhookSource.includes('schedulePaidTopupFulfillment') &&
    !webhookSource.includes('claim_topup_fulfillment') &&
    !webhookSource.includes('recover_topup_fulfillment') &&
    !webhookSource.includes('DTONE_')
);
const succeededIntent = evaluateTopupPaymentIntentSucceeded({
  status: 'succeeded',
  metadata: validEvent().metadata,
  paymentIntentId: 'pi_test_599',
  amount: 599,
  amountReceived: 599,
  currency: 'usd',
  expectedCents: 599,
  environment: 'test',
});
check('valid 5.99 PaymentIntent is ready to confirm', succeededIntent.confirm && succeededIntent.amountCents === 599 && succeededIntent.paymentIntentId === 'pi_test_599');
check(
  'amount received below the order total is rejected',
  !evaluateTopupPaymentIntentSucceeded({ ...succeededIntentFields(), amountReceived: 598 }).confirm
);
check(
  'incorrect PaymentIntent currency is rejected',
  !evaluateTopupPaymentIntentSucceeded({ ...succeededIntentFields(), currency: 'eur' }).confirm
);
check('payment intent success confirms a top-up through the database', webhookSource.includes('evaluateTopupPaymentIntentSucceeded'));
check('create-payment uses the server idempotency key', paymentSource.includes("'Idempotency-Key': request.idempotencyKey"));
check('create-payment claims the order before payment', paymentSource.includes("'claim_topup_checkout'"));
check('create-payment keeps the authenticated user on the claim', paymentSource.includes('p_user_id: authUser.id'));
check('top-up payment does not use Stripe search', !paymentSource.includes('/search') && !webhookSource.includes('/search'));
check('data-request checkout remains a Checkout Session', paymentSource.includes('async function createStripeCheckoutSession'));
check(
  'migration does not change catalog prices',
  !migrationSource.includes('topup_products') && !reconciliationSource.includes('topup_products') && !intentSource.includes('topup_products')
);
check('replacement is a separate locked step', intentSource.includes('begin_topup_payment_replacement') && intentSource.includes("result', 'reconcile_intent'"));
check(
  'retry window stays inside the idempotency retention period',
  CHECKOUT_IDEMPOTENCY_RETRY_HOURS === 23 &&
    STRIPE_WEBHOOK_TOLERANCE_SECONDS === 300 &&
    intentSource.includes("interval '23 hours'") &&
    !intentSource.includes('client_secret')
);

let blockedCreates = 0;
const blockedLookup = await prepareTopupPayment({
  claim: {
    result: 'reconcile_intent',
    order_id: orderId,
    total_usd: '5.99',
    product_name: 'Natcom Airtime $5',
    idempotency_key: 'boulio_old',
    payment_intent_id: 'pi_old',
    checkout_attempt: 1,
  },
  userId: ownerId,
  environment: 'test',
  createPaymentIntent: async () => {
    blockedCreates += 1;
    return null;
  },
  savePaymentIntent: async () => null,
  retrievePaymentIntent: async () => ({ ok: false, reason: 'unavailable' }),
  beginReplacement: async () => {
    blockedCreates += 1;
    return { result: 'create', idempotency_key: 'should_not_run', order_id: orderId, total_usd: '5.99', product_name: 'Natcom', checkout_attempt: 2 };
  },
});
check('Stripe API failure does not start a replacement', !blockedLookup.ok && blockedLookup.code === 'PAYMENT_UNAVAILABLE' && blockedCreates === 0);
const blockedCheckout = await prepareTopupPayment({
  claim: {
    result: 'reconcile_checkout',
    order_id: orderId,
    total_usd: '5.99',
    product_name: 'Natcom Airtime $5',
    idempotency_key: 'boulio_old',
    session_id: 'cs_open',
    checkout_attempt: 1,
  },
  userId: ownerId,
  environment: 'test',
  createPaymentIntent: async () => {
    blockedCreates += 1;
    return null;
  },
  savePaymentIntent: async () => null,
  retrieveSession: async () => ({
    ok: true,
    value: sessionSnapshot('cs_open', 'open', 'unpaid'),
  }),
});
check('an open hosted checkout blocks a second payable payment', !blockedCheckout.ok && blockedCheckout.code === 'PAYMENT_CHANNEL_BLOCKED' && blockedCreates === 0);

const wrongOrder = await reuseRetrievedIntent(matchingIntent('pi_old', { metadata: orderMetadata(missingOrderId) }));
check(
  'retrieved PaymentIntent with another order is rejected',
  !wrongOrder.result.ok && wrongOrder.result.code === 'PAYMENT_REJECTED' && wrongOrder.created === 0 && !hasClientSecret(wrongOrder.result)
);
const wrongOwner = await reuseRetrievedIntent(matchingIntent('pi_old', { metadata: orderMetadata(orderId, otherId) }));
check(
  'retrieved PaymentIntent with another owner is rejected',
  !wrongOwner.result.ok && wrongOwner.result.code === 'PAYMENT_REJECTED' && wrongOwner.created === 0 && !hasClientSecret(wrongOwner.result)
);
const wrongEnvironment = await reuseRetrievedIntent(matchingIntent('pi_old', { metadata: orderMetadata(orderId, ownerId, 'live') }));
const wrongLivemode = await reuseRetrievedIntent(matchingIntent('pi_old', { livemode: true }));
check(
  'retrieved PaymentIntent with another environment or livemode is rejected',
  !wrongEnvironment.result.ok &&
    wrongEnvironment.result.code === 'PAYMENT_REJECTED' &&
    !wrongLivemode.result.ok &&
    wrongLivemode.result.code === 'PAYMENT_REJECTED' &&
    wrongEnvironment.created === 0 &&
    wrongLivemode.created === 0 &&
    !hasClientSecret(wrongEnvironment.result) &&
    !hasClientSecret(wrongLivemode.result)
);
const wrongId = await reuseRetrievedIntent(matchingIntent('pi_other'));
check(
  'retrieved Stripe object id must match the stored payment reference',
  !wrongId.result.ok && wrongId.result.code === 'PAYMENT_REJECTED' && wrongId.created === 0 && !hasClientSecret(wrongId.result)
);
check('a mismatched PaymentIntent does not return a client secret', !hasClientSecret(wrongOrder.result) && !hasClientSecret(wrongId.result));

let unpaidCreates = 0;
const unpaidCheckout = await prepareTopupPayment({
  claim: checkoutClaim('cs_unpaid'),
  userId: ownerId,
  environment: 'test',
  createPaymentIntent: async () => {
    unpaidCreates += 1;
    return null;
  },
  savePaymentIntent: async () => null,
  retrieveSession: async () => ({ ok: true, value: sessionSnapshot('cs_unpaid', 'complete', 'unpaid') }),
  beginReplacement: async () => {
    unpaidCreates += 1;
    return { result: 'create', idempotency_key: 'should_not_run', order_id: orderId, total_usd: '5.99', product_name: 'Natcom', checkout_attempt: 2 };
  },
});
check(
  'a completed unpaid Checkout session stays blocked',
  !unpaidCheckout.ok && unpaidCheckout.code === 'PAYMENT_CHANNEL_BLOCKED' && unpaidCreates === 0
);

let replacementCreates = 0;
const expiredCheckout = await prepareTopupPayment({
  claim: checkoutClaim('cs_expired'),
  userId: ownerId,
  environment: 'test',
  createPaymentIntent: async (request) => {
    replacementCreates += 1;
    return matchingIntent('pi_replacement', {
      clientSecret: 'secret_replacement',
      amount: request.amountCents,
      metadata: orderMetadata(request.orderId, request.userId, request.environment),
    });
  },
  savePaymentIntent: async () => ({ result: 'saved', payment_intent_id: 'pi_replacement' }),
  retrieveSession: async () => ({ ok: true, value: sessionSnapshot('cs_expired', 'expired', 'unpaid') }),
  beginReplacement: async () => ({
    result: 'create',
    idempotency_key: 'boulio_replacement',
    order_id: orderId,
    total_usd: '5.99',
    product_name: 'Natcom Airtime $5',
    checkout_attempt: 2,
  }),
});
check(
  'an expired Checkout session can be replaced by one PaymentIntent',
  expiredCheckout.ok && expiredCheckout.code === 'PAYMENT_INTENT_CREATED' && expiredCheckout.paymentIntentId === 'pi_replacement' && replacementCreates === 1
);

let paidConfirms = 0;
let paidCreates = 0;
const paidCheckout = await prepareTopupPayment({
  claim: checkoutClaim('cs_paid'),
  userId: ownerId,
  environment: 'test',
  createPaymentIntent: async () => {
    paidCreates += 1;
    return null;
  },
  savePaymentIntent: async () => null,
  retrieveSession: async () => ({
    ok: true,
    value: sessionSnapshot('cs_paid', 'complete', 'paid', 'pi_paid_legacy'),
  }),
  confirmPayment: async () => {
    paidConfirms += 1;
    return { result: 'paid' };
  },
});
check(
  'a paid legacy Checkout session is reconciled without a new PaymentIntent',
  !paidCheckout.ok && paidCheckout.code === 'ORDER_ALREADY_PAID' && paidConfirms === 1 && paidCreates === 0
);
check('fulfillment claim function remains present', fulfillmentSource.includes('claim_topup_fulfillment'));

await runDatabaseChecks();

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}

console.log('payment integrity checks passed');

function succeededIntentFields() {
  return {
    status: 'succeeded',
    metadata: {
      target_type: 'topup_order',
      target_id: orderId,
      user_id: ownerId,
      environment: 'test',
    },
    paymentIntentId: 'pi_test_599',
    amount: 599,
    amountReceived: 599,
    currency: 'usd',
    expectedCents: 599,
    environment: 'test' as const,
  };
}

function validEvent() {
  return {
    paymentStatus: 'paid',
    metadata: {
      target_type: 'topup_order',
      target_id: orderId,
      user_id: ownerId,
      environment: 'test',
    },
    sessionId: 'cs_test_599',
    paymentIntentId: 'pi_test_599',
    amountTotal: 599,
    currency: 'usd',
    expectedCents: 599,
    environment: 'test' as const,
  };
}

async function runDatabaseChecks() {
  spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  const started = spawnSync(
    'docker',
    ['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=sandbox', '-e', 'POSTGRES_DB=boulio_sandbox', 'postgres:17-alpine'],
    { encoding: 'utf8' }
  );
  if (started.status !== 0) {
    check('isolated database started', false);
    return;
  }

  try {
    let databaseReady = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const ready = spawnSync(
        'docker',
        ['exec', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-tA', '-c', 'select 1'],
        { encoding: 'utf8' }
      );
      if (ready.status === 0 && ready.stdout.trim() === '1') {
        databaseReady = true;
        break;
      }
      await delay(250);
    }
    if (!databaseReady) {
      check('isolated database accepted connections', false);
      return;
    }

    psql(`
      create schema if not exists auth;
      create table if not exists auth.users (id uuid primary key);
      create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create or replace function auth.role() returns text language sql stable as $$ select 'anon'::text $$;
      do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
      do $$ begin create role anon; exception when duplicate_object then null; end $$;
      do $$ begin create role service_role; exception when duplicate_object then null; end $$;
    `);

    const migrations = spawnSync('bash', ['-lc', 'ls supabase/migrations/*.sql | sort'], { cwd: root, encoding: 'utf8' });
    for (const file of migrations.stdout.trim().split('\n')) {
      const applied = spawnSync(
        'docker',
        ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-q'],
        { cwd: root, input: readFileSync(join(root, file)), encoding: 'utf8' }
      );
      if (applied.status !== 0) {
        console.error(applied.stderr);
        check(`migration ${file}`, false);
        return;
      }
    }

    psql(`
      insert into auth.users (id) values ('${ownerId}'), ('${otherId}');
      insert into public.topup_orders (
        id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status
      ) values (
        '${orderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test',
        5.00, 0.99, 5.99, 'pending_payment', 'unpaid'
      );
    `);

    const before = snapshot();
    const forbidden = callClaim(otherId);
    check('unauthorized order access is rejected', forbidden.result === 'forbidden' && snapshot() === before);
    check('missing order is not a payable session', callClaim(ownerId, missingOrderId).result === 'not_found');

    const anon = spawnSync(
      'docker',
      ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-tA'],
      { input: `set role anon; select public.claim_topup_checkout('${orderId}'::uuid, '${ownerId}'::uuid);`, encoding: 'utf8' }
    );
    check('anonymous role cannot claim checkout', anon.status !== 0);

    const concurrent = await Promise.all([callClaimAsync(ownerId), callClaimAsync(ownerId)]);
    const keys = concurrent.map((claim) => claim.idempotency_key);
    check(
      'concurrent PaymentIntent creation shares one idempotency key',
      keys[0] != null && keys[0] === keys[1] && concurrent.filter((claim) => claim.result === 'create').length === 1
    );
    check('concurrent claims do not store a PaymentIntent yet', snapshot().startsWith('|'));

    const intents = new Map<string, PaymentIntentSnapshot>();
    let createCalls = 0;
    const requests: StripeCheckoutRequest[] = [];
    let failNext = false;
    const stripe = {
      intent: 'reusable' as 'unavailable' | 'reusable' | 'processing' | 'canceled' | 'succeeded' | 'succeeded-short',
      specialId: '',
      session: 'open' as 'open' | 'expired' | 'unavailable',
      confirm: 'database' as 'database' | 'fail',
    };

    async function createPaymentIntent(request: StripeCheckoutRequest): Promise<PaymentIntentSnapshot | null> {
      createCalls += 1;
      requests.push(request);
      if (failNext) {
        failNext = false;
        return null;
      }
      const existing = intents.get(request.idempotencyKey);
      if (existing) {
        return existing;
      }
      const created: PaymentIntentSnapshot = {
        id: `pi_test_${intents.size + 1}`,
        status: 'requires_payment_method',
        amount: request.amountCents,
        amountReceived: 0,
        currency: 'usd',
        clientSecret: `secret_${request.idempotencyKey}`,
        livemode: false,
        metadata: orderMetadata(request.orderId, request.userId, request.environment),
      };
      intents.set(request.idempotencyKey, created);
      return created;
    }

    psql(`update public.topup_orders set checkout_attempt_started_at = now() - interval '24 hours' where id = '${orderId}';`);
    const staleKey = keys[0] ?? '';
    const stale = await pay(orderId, createPaymentIntent, stripe);
    check(
      'interrupted creation beyond the retry window does not create another PaymentIntent',
      !stale.ok &&
        stale.code === 'PAYMENT_UNAVAILABLE' &&
        createCalls === 0 &&
        psql(`select stripe_checkout_idempotency_key from public.topup_orders where id = '${orderId}';`) === staleKey
    );

    psql(`update public.topup_orders set checkout_attempt_started_at = now() where id = '${orderId}';`);
    failNext = true;
    const interrupted = await pay(orderId, createPaymentIntent, stripe);
    check(
      'interrupted creation within the retry window does not store a PaymentIntent',
      !interrupted.ok && interrupted.code === 'PAYMENT_CREATE_FAILED' && !snapshot().includes('pi_test_')
    );
    const recovered = await pay(orderId, createPaymentIntent, stripe);
    check(
      'interrupted creation recovers the same key for a 5.99 USD PaymentIntent',
      recovered.ok &&
        recovered.code === 'PAYMENT_INTENT_CREATED' &&
        requests.at(-1)?.idempotencyKey === staleKey &&
        requests.at(-1)?.amountCents === 599 &&
        recovered.clientSecret === `secret_${staleKey}`
    );
    check(
      'client secrets are not stored',
      psql(`select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'topup_orders' and column_name ilike '%client_secret%';`) === '0' &&
        !snapshot().includes('secret_')
    );
    const repeated = await pay(orderId, createPaymentIntent, stripe);
    const repeatedAgain = await pay(orderId, createPaymentIntent, stripe);
    check(
      'duplicate payment requests reuse one PaymentIntent',
      repeated.ok &&
        repeated.code === 'PAYMENT_INTENT_REUSED' &&
        repeatedAgain.code === 'PAYMENT_INTENT_REUSED' &&
        repeated.paymentIntentId === recovered.paymentIntentId &&
        repeatedAgain.paymentIntentId === recovered.paymentIntentId &&
        createCalls === 2
    );

    stripe.specialId = recovered.paymentIntentId ?? '';
    stripe.intent = 'processing';
    const processingCalls = createCalls;
    const processing = await pay(orderId, createPaymentIntent, stripe);
    check(
      'a processing PaymentIntent stays unresolved',
      !processing.ok && processing.code === 'PAYMENT_UNAVAILABLE' && createCalls === processingCalls && orderState().payment_status === 'unpaid'
    );

    stripe.intent = 'unavailable';
    const beforeFailure = snapshot();
    const lookupFailed = await pay(orderId, createPaymentIntent, stripe);
    check('Stripe API failure leaves the PaymentIntent unchanged', !lookupFailed.ok && lookupFailed.code === 'PAYMENT_UNAVAILABLE' && snapshot() === beforeFailure);

    stripe.intent = 'canceled';
    stripe.specialId = recovered.paymentIntentId ?? '';
    const beforeReplacement = createCalls;
    const replaced = await pay(orderId, createPaymentIntent, stripe);
    check(
      'a canceled PaymentIntent is replaced once',
      replaced.ok && replaced.paymentIntentId !== recovered.paymentIntentId && createCalls === beforeReplacement + 1
    );

    stripe.specialId = replaced.paymentIntentId ?? '';
    const beforeConcurrent = createCalls;
    const [leftReplacement, rightReplacement] = await Promise.all([
      pay(orderId, createPaymentIntent, stripe),
      pay(orderId, createPaymentIntent, stripe),
    ]);
    const replacementIds = [leftReplacement, rightReplacement].flatMap((result) => (result.ok ? [result.paymentIntentId] : []));
    check(
      'concurrent replacement requests create one PaymentIntent',
      leftReplacement.ok && rightReplacement.ok && new Set(replacementIds).size === 1 && createCalls > beforeConcurrent && createCalls <= beforeConcurrent + 2
    );

    const channelOrderId = '55555555-5555-4555-8555-555555555555';
    psql(`
      insert into public.topup_orders (
        id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status,
        stripe_checkout_session_id, checkout_claim_status, checkout_attempt, stripe_checkout_idempotency_key
      ) values (
        '${channelOrderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000001', 'Channel',
        5.00, 0.99, 5.99, 'pending_payment', 'unpaid',
        'cs_channel', 'open', 1, 'boulio_channel'
      );
    `);
    stripe.intent = 'reusable';
    stripe.session = 'open';
    const channelCalls = createCalls;
    const blockedChannel = await pay(channelOrderId, createPaymentIntent, stripe);
    const channelSession = psql(`select coalesce(stripe_checkout_session_id, '') || '|' || coalesce(stripe_payment_intent_id, '') from public.topup_orders where id = '${channelOrderId}';`);
    check(
      'an open hosted checkout is not joined by a PaymentIntent',
      !blockedChannel.ok && blockedChannel.code === 'PAYMENT_CHANNEL_BLOCKED' && createCalls === channelCalls && channelSession === 'cs_channel|'
    );
    stripe.session = 'expired';
    const channelReplacement = await pay(channelOrderId, createPaymentIntent, stripe);
    const channelAfter = psql(`select coalesce(stripe_checkout_session_id, '') || '|' || coalesce(stripe_payment_intent_id, '') from public.topup_orders where id = '${channelOrderId}';`);
    check(
      'a Checkout session that can no longer be paid is replaced by one PaymentIntent',
      channelReplacement.ok && channelAfter.startsWith('|pi_test_') && createCalls === channelCalls + 1
    );
    check(
      'no order has both a Checkout session and a PaymentIntent',
      psql(`select count(*) from public.topup_orders where stripe_checkout_session_id is not null and stripe_payment_intent_id is not null;`) === '0'
    );

    const paymentIntentId = psql(`select stripe_payment_intent_id from public.topup_orders where id = '${orderId}';`);
    stripe.specialId = paymentIntentId;
    const unpaid = orderState();
    const wrongAmount = confirmIntent(598, 'usd', paymentIntentId, ownerId);
    const wrongCurrency = confirmIntent(599, 'eur', paymentIntentId, ownerId);
    const wrongIntent = confirmIntent(599, 'usd', 'pi_test_wrong', ownerId);
    const wrongUser = confirmIntent(599, 'usd', paymentIntentId, otherId);
    const wrongOrder = confirmIntent(599, 'usd', paymentIntentId, ownerId, missingOrderId);
    check('incorrect amount does not mark the order paid', wrongAmount.result === 'amount_mismatch' && samePaymentState(unpaid, orderState()));
    check('incorrect currency does not mark the order paid', wrongCurrency.result === 'currency_mismatch' && samePaymentState(unpaid, orderState()));
    check('incorrect PaymentIntent does not mark the order paid', wrongIntent.result === 'intent_mismatch' && samePaymentState(unpaid, orderState()));
    check('incorrect owner does not mark the order paid', wrongUser.result === 'order_mismatch' && samePaymentState(unpaid, orderState()));
    check('incorrect order does not mark the order paid', wrongOrder.result === 'not_found' && samePaymentState(unpaid, orderState()));

    stripe.intent = 'succeeded-short';
    const shortCalls = createCalls;
    const shortPaid = await pay(orderId, createPaymentIntent, stripe);
    check(
      'incorrect amount received is not recorded and does not create another PaymentIntent',
      !shortPaid.ok && shortPaid.code === 'PAYMENT_REJECTED' && createCalls === shortCalls && samePaymentState(unpaid, orderState()) && snapshot().startsWith(`${paymentIntentId}|`)
    );

    stripe.intent = 'succeeded';
    stripe.confirm = 'fail';
    const failedRecord = await pay(orderId, createPaymentIntent, stripe);
    check(
      'database confirmation failure is not acknowledged',
      !failedRecord.ok &&
        failedRecord.code === 'PAYMENT_NOT_RECORDED' &&
        orderState().payment_status === 'unpaid' &&
        createCalls === shortCalls &&
        snapshot().startsWith(`${paymentIntentId}|`)
    );

    stripe.confirm = 'database';
    const [firstPaid, secondPaid] = await Promise.all([pay(orderId, createPaymentIntent, stripe), pay(orderId, createPaymentIntent, stripe)]);
    const paid = orderState();
    check(
      'a previously succeeded PaymentIntent is reconciled once',
      firstPaid.code === 'ORDER_ALREADY_PAID' &&
        secondPaid.code === 'ORDER_ALREADY_PAID' &&
        paid.payment_status === 'paid' &&
        paid.status === 'paid' &&
        paid.total_usd === '5.99' &&
        createCalls === shortCalls &&
        snapshot().startsWith(`${paymentIntentId}|`)
    );
    check('payment confirmation does not start fulfillment', paid.supplier_status === 'not_sent' && paid.supplier_reference === '');
    const duplicate = confirmIntent(599, 'usd', paymentIntentId, ownerId);
    check('duplicate webhook delivery does not change paid_at', duplicate.result === 'already_processed' && orderState().paid_at === paid.paid_at);
    check('a paid order cannot start another payment', callClaim(ownerId).result === 'paid');

    const firstClaim = psql(`select count(*) from public.claim_topup_fulfillment('${orderId}'::uuid, 'bt_integrity');`);
    const secondClaim = psql(`select count(*) from public.claim_topup_fulfillment('${orderId}'::uuid, 'bt_integrity_2');`);
    check('existing fulfillment claim still allows one claim', firstClaim === '1' && secondClaim === '0');

    check(
      'catalog price and mappings stay unchanged',
      psql(`select count(*) from public.topup_products;`) === '16' &&
        psql(`select total_usd from public.topup_products where name = 'Natcom Airtime $5';`) === '5.99' &&
        psql(`select count(*) from public.topup_products where external_product_id is not null;`) === '0'
    );
  } finally {
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  }
}

async function pay(
  targetOrderId: string,
  createPaymentIntent: (request: StripeCheckoutRequest) => Promise<PaymentIntentSnapshot | null>,
  stripe: {
    intent: 'unavailable' | 'reusable' | 'processing' | 'canceled' | 'succeeded' | 'succeeded-short';
    specialId: string;
    session: 'open' | 'expired' | 'unavailable';
    confirm: 'database' | 'fail';
  }
) {
  const claim = callClaim(ownerId, targetOrderId);
  return prepareTopupPayment({
    claim,
    userId: ownerId,
    environment: 'test',
    createPaymentIntent,
    savePaymentIntent: (input) =>
      json(
        `select public.save_topup_payment_intent('${input.orderId}'::uuid, '${input.userId}'::uuid, '${input.idempotencyKey}', '${input.paymentIntentId}')`
      ),
    retrievePaymentIntent: async (paymentIntentId) => {
      if (stripe.intent === 'unavailable') {
        return { ok: false, reason: 'unavailable' as const };
      }
      const mode = paymentIntentId === stripe.specialId ? stripe.intent : 'reusable';
      return { ok: true as const, value: intentSnapshot(paymentIntentId, mode, targetOrderId) };
    },
    cancelPaymentIntent: async (paymentIntentId) => ({ ok: true, value: intentSnapshot(paymentIntentId, 'canceled', targetOrderId) }),
    retrieveSession: async (sessionId) => {
      if (stripe.session === 'unavailable') {
        return { ok: false, reason: 'unavailable' as const };
      }
      return {
        ok: true as const,
        value: sessionSnapshot(
          sessionId,
          stripe.session === 'expired' ? 'expired' : 'open',
          'unpaid',
          null,
          targetOrderId
        ),
      };
    },
    confirmPayment: (input) =>
      stripe.confirm === 'fail'
        ? Promise.resolve(null)
        : confirmIntentAsync(input.amountCents, input.currency, input.paymentIntentId, ownerId, input.orderId, input.sessionId),
    beginReplacement: (input) => {
      const paymentIntentSql = input.expectedPaymentIntentId == null ? 'null' : `'${input.expectedPaymentIntentId}'`;
      const sessionSql = input.expectedSessionId == null ? 'null' : `'${input.expectedSessionId}'`;
      return jsonAsync(
        `select public.begin_topup_payment_replacement('${targetOrderId}'::uuid, '${ownerId}'::uuid, ${input.expectedAttempt}, ${paymentIntentSql}, ${sessionSql})`
      );
    },
    claimAgain: () => jsonAsync(`select public.claim_topup_checkout('${targetOrderId}'::uuid, '${ownerId}'::uuid)`),
  });
}

function intentSnapshot(
  id: string,
  mode: 'reusable' | 'processing' | 'canceled' | 'succeeded' | 'succeeded-short',
  targetOrderId = orderId
): PaymentIntentSnapshot {
  const identity = {
    livemode: false as boolean | null,
    metadata: orderMetadata(targetOrderId),
  };
  if (mode === 'processing') {
    return { id, status: 'processing', amount: 599, amountReceived: 0, currency: 'usd', clientSecret: null, ...identity };
  }
  if (mode === 'canceled') {
    return { id, status: 'canceled', amount: 599, amountReceived: 0, currency: 'usd', clientSecret: null, ...identity };
  }
  if (mode === 'succeeded') {
    return { id, status: 'succeeded', amount: 599, amountReceived: 599, currency: 'usd', clientSecret: null, ...identity };
  }
  if (mode === 'succeeded-short') {
    return { id, status: 'succeeded', amount: 599, amountReceived: 598, currency: 'usd', clientSecret: null, ...identity };
  }
  return {
    id,
    status: 'requires_payment_method',
    amount: 599,
    amountReceived: 0,
    currency: 'usd',
    clientSecret: `secret_reuse_${id}`,
    ...identity,
  };
}

function orderMetadata(targetId = orderId, userId = ownerId, environment: 'test' | 'live' = 'test') {
  return {
    target_type: 'topup_order',
    target_id: targetId,
    user_id: userId,
    environment,
  };
}

function matchingIntent(id: string, patch: Partial<PaymentIntentSnapshot> = {}): PaymentIntentSnapshot {
  return {
    ...intentSnapshot(id, 'reusable'),
    ...patch,
  };
}

function sessionSnapshot(
  id: string,
  status: string,
  paymentStatus: string,
  paymentIntentId: string | null = null,
  targetOrderId = orderId
): StripeSessionSnapshot {
  return {
    id,
    status,
    paymentStatus,
    amountTotal: 599,
    currency: 'usd',
    url: status === 'open' ? `https://checkout.test/${id}` : null,
    expiresAt: null,
    paymentIntentId,
    livemode: false,
    metadata: orderMetadata(targetOrderId),
  };
}

function checkoutClaim(sessionId: string): CheckoutClaim {
  return {
    result: 'reconcile_checkout',
    order_id: orderId,
    total_usd: '5.99',
    product_name: 'Natcom Airtime $5',
    idempotency_key: 'boulio_old',
    session_id: sessionId,
    checkout_attempt: 1,
  };
}

async function reuseRetrievedIntent(intent: PaymentIntentSnapshot) {
  let created = 0;
  const result = await prepareTopupPayment({
    claim: {
      result: 'reconcile_intent',
      order_id: orderId,
      total_usd: '5.99',
      product_name: 'Natcom Airtime $5',
      idempotency_key: 'boulio_old',
      payment_intent_id: 'pi_old',
      checkout_attempt: 1,
    },
    userId: ownerId,
    environment: 'test',
    createPaymentIntent: async () => {
      created += 1;
      return null;
    },
    savePaymentIntent: async () => null,
    retrievePaymentIntent: async () => ({ ok: true, value: intent }),
    beginReplacement: async () => {
      created += 1;
      return {
        result: 'create',
        idempotency_key: 'should_not_run',
        order_id: orderId,
        total_usd: '5.99',
        product_name: 'Natcom',
        checkout_attempt: 2,
      };
    },
  });
  return { result, created };
}

function hasClientSecret(result: PaymentPreparation) {
  return result.ok && typeof result.clientSecret === 'string' && result.clientSecret.length > 0;
}

function callClaim(userId: string, targetOrderId = orderId) {
  return json(`select public.claim_topup_checkout('${targetOrderId}'::uuid, '${userId}'::uuid)`);
}

function callClaimAsync(userId: string) {
  return jsonAsync(`select public.claim_topup_checkout('${orderId}'::uuid, '${userId}'::uuid)`);
}

function confirmIntent(
  cents: number,
  currency: string,
  paymentIntentId: string | null,
  userId: string,
  targetOrderId = orderId,
  sessionId: string | null = null
) {
  const paymentIntentSql = paymentIntentId == null ? 'null' : `'${paymentIntentId}'`;
  const sessionSql = sessionId == null ? 'null' : `'${sessionId}'`;
  return json(
    `select public.confirm_topup_payment('${targetOrderId}'::uuid, '${userId}'::uuid, ${sessionSql}, ${paymentIntentSql}, ${cents}, '${currency}')`
  );
}

function confirmIntentAsync(
  cents: number,
  currency: string,
  paymentIntentId: string | null,
  userId: string,
  targetOrderId = orderId,
  sessionId: string | null = null
) {
  const paymentIntentSql = paymentIntentId == null ? 'null' : `'${paymentIntentId}'`;
  const sessionSql = sessionId == null ? 'null' : `'${sessionId}'`;
  return jsonAsync(
    `select public.confirm_topup_payment('${targetOrderId}'::uuid, '${userId}'::uuid, ${sessionSql}, ${paymentIntentSql}, ${cents}, '${currency}')`
  );
}

function orderState() {
  const [payment_status, status, supplier_status, supplier_reference, total_usd, paid_at] = psql(
    `select payment_status || '|' || status || '|' || supplier_status || '|' || coalesce(supplier_reference, '') || '|' || total_usd::text || '|' || coalesce(paid_at::text, '') from public.topup_orders where id = '${orderId}'`
  ).split('|');
  return { payment_status, status, supplier_status, supplier_reference, total_usd, paid_at };
}

function samePaymentState(left: ReturnType<typeof orderState>, right: ReturnType<typeof orderState>) {
  return left.payment_status === right.payment_status && left.status === right.status && left.supplier_status === right.supplier_status && left.paid_at === right.paid_at;
}

function snapshot() {
  return psql(
    `select coalesce(stripe_payment_intent_id, '') || '|' || coalesce(stripe_checkout_session_id, '') || '|' || coalesce(stripe_checkout_idempotency_key, '') || '|' || checkout_claim_status || '|' || checkout_attempt::text || '|' || payment_status from public.topup_orders where id = '${orderId}'`
  );
}

function json(sql: string): CheckoutClaim & { paid_at?: string; payment_status?: string; supplier_status?: string; supplier_reference?: string | null } {
  return JSON.parse(psql(sql));
}

async function jsonAsync(sql: string) {
  return JSON.parse(await psqlAsync(sql)) as CheckoutClaim & { result: string; paid_at?: string };
}

function psql(sql: string) {
  const result = spawnSync(
    'docker',
    ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-tA'],
    { input: sql, encoding: 'utf8' }
  );
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout);
  }
  return result.stdout.trim();
}

function psqlAsync(sql: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-tA']);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (status) => {
      if (status !== 0) {
        reject(new Error(stderr || stdout));
        return;
      }
      resolve(stdout.trim());
    });
    child.stdin.end(sql);
  });
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
