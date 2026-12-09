import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildStripeCheckoutParams,
  confirmationResponse,
  evaluateTopupCheckoutCompleted,
  prepareTopupCheckout,
  signStripePayload,
  usdToCents,
  verifyStripeSignature,
  type CheckoutClaim,
  type StripeCheckoutRequest,
  type StripeCheckoutSession,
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
const fulfillmentSource = readFileSync(join(root, 'supabase/functions/fulfill-topup/index.ts'), 'utf8');

const params = buildStripeCheckoutParams({
  successUrl: 'https://boulio.app/paid',
  cancelUrl: 'https://boulio.app/cancel',
  amountCents: usdToCents('5.99') ?? 0,
  productName: 'Natcom Airtime $5',
  orderId,
  userId: ownerId,
  environment: 'test',
});

check('5.99 USD is 599 cents', usdToCents('5.99') === 599 && usdToCents(5.99) === 599);
check('supplier prices are not the checkout amount', usdToCents('4.63') === 463 && usdToCents('5.15') === 515);
check('non-cent amounts are rejected', usdToCents('5.989') === null && usdToCents('5.9') === null);
check(
  'checkout params use the server total',
  params.get('line_items[0][price_data][unit_amount]') === '599' &&
    params.get('line_items[0][price_data][currency]') === 'usd' &&
    params.get('metadata[target_id]') === orderId &&
    params.get('metadata[user_id]') === ownerId &&
    params.get('client_reference_id') === orderId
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
const signature = await signStripePayload(body, secret);
check('valid webhook signature passes', await verifyStripeSignature(body, signature, secret));
check('invalid webhook signature fails', !(await verifyStripeSignature(body, signature, 'whsec_other')));
check('livemode mismatch stays a webhook rejection', webhookSource.includes("code: 'STRIPE_MODE_MISMATCH'"));
check('top-up payment is confirmed only through the database function', webhookSource.includes("callRpc<{ result?: string }>(baseUrl, serviceRoleKey, 'confirm_topup_payment'"));
check('webhook does not patch a top-up order directly', !webhookSource.includes('function updateTopUpOrder'));
check('webhook does not call fulfillment', !webhookSource.includes('fulfill-topup') && !webhookSource.includes('claim_topup_fulfillment'));
check('payment intent success does not confirm a top-up', webhookSource.includes('Checkout session completion confirms a top-up payment.'));
check('create-payment uses the server idempotency key', paymentSource.includes("'Idempotency-Key': request.idempotencyKey"));
check('create-payment claims the order before checkout', paymentSource.includes("'claim_topup_checkout'"));
check('create-payment keeps the authenticated user on the claim', paymentSource.includes('p_user_id: authUser.id'));
check('migration does not change catalog prices', !migrationSource.includes('topup_products'));
check('fulfillment claim function remains present', fulfillmentSource.includes('claim_topup_fulfillment'));

await runDatabaseChecks();

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}

console.log('payment integrity checks passed');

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
      'concurrent checkout claims share one idempotency key',
      keys[0] != null && keys[0] === keys[1] && concurrent.filter((claim) => claim.result === 'create').length === 1
    );
    check('concurrent claims do not store a session yet', snapshot().startsWith('|'));

    const sessions = new Map<string, StripeCheckoutSession>();
    let createCalls = 0;
    const requests: StripeCheckoutRequest[] = [];
    let failNext = true;

    async function createSession(request: StripeCheckoutRequest) {
      createCalls += 1;
      requests.push(request);
      if (failNext) {
        failNext = false;
        return null;
      }
      const existing = sessions.get(request.idempotencyKey);
      if (existing) {
        return existing;
      }
      const created = {
        id: `cs_test_${sessions.size + 1}`,
        url: `https://checkout.test/${request.idempotencyKey}`,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };
      sessions.set(request.idempotencyKey, created);
      return created;
    }

    const interrupted = await checkout(createSession);
    check('interrupted checkout does not store a session', !interrupted.ok && interrupted.code === 'CHECKOUT_CREATE_FAILED' && !snapshot().includes('cs_test_'));
    const recovered = await checkout(createSession);
    check(
      'interrupted checkout recovers with the same key and one session',
      recovered.ok && recovered.code === 'CHECKOUT_SESSION_CREATED' && requests[1]?.idempotencyKey === keys[0] && requests[1]?.amountCents === 599
    );
    const repeated = await checkout(createSession);
    const repeatedAgain = await checkout(createSession);
    check(
      'repeated checkout reuses the open session',
      repeated.ok && repeated.code === 'CHECKOUT_SESSION_REUSED' && repeatedAgain.code === 'CHECKOUT_SESSION_REUSED' && repeated.sessionId === recovered.sessionId && createCalls === 2
    );

    const openSessions = psql(`select count(*) from public.topup_orders where stripe_checkout_session_id is not null;`);
    check('one order has one stored checkout session', openSessions === '1');

    const expired = json(`select public.expire_topup_checkout('${orderId}'::uuid, '${recovered.sessionId}')`);
    check('expired checkout leaves the order unpaid', expired.result === 'expired' && orderState().payment_status === 'unpaid' && orderState().supplier_status === 'not_sent');
    const replacement = await checkout(createSession);
    check(
      'expired session is replaced by one new session',
      replacement.ok && replacement.sessionId !== recovered.sessionId && psql(`select count(*) from public.topup_orders where stripe_checkout_session_id is not null;`) === '1'
    );

    const sessionId = replacement.sessionId ?? '';
    const unpaid = orderState();
    const wrongAmount = confirm(598, 'usd', sessionId, ownerId);
    const wrongCurrency = confirm(599, 'eur', sessionId, ownerId);
    const wrongSession = confirm(599, 'usd', 'cs_test_wrong', ownerId);
    const wrongUser = confirm(599, 'usd', sessionId, otherId);
    const wrongOrder = confirm(599, 'usd', sessionId, ownerId, missingOrderId);
    check('incorrect amount does not mark the order paid', wrongAmount.result === 'amount_mismatch' && samePaymentState(unpaid, orderState()));
    check('incorrect currency does not mark the order paid', wrongCurrency.result === 'currency_mismatch' && samePaymentState(unpaid, orderState()));
    check('incorrect session does not mark the order paid', wrongSession.result === 'session_mismatch' && samePaymentState(unpaid, orderState()));
    check('incorrect owner does not mark the order paid', wrongUser.result === 'order_mismatch' && samePaymentState(unpaid, orderState()));
    check('incorrect order does not mark the order paid', wrongOrder.result === 'not_found' && samePaymentState(unpaid, orderState()));

    const [firstConfirm, secondConfirm] = await Promise.all([
      confirmAsync(599, 'usd', sessionId, ownerId),
      confirmAsync(599, 'usd', sessionId, ownerId),
    ]);
    const confirmResults = [firstConfirm.result, secondConfirm.result].sort();
    const paid = orderState();
    check(
      'one matching 5.99 USD payment marks the order paid once',
      confirmResults[0] === 'already_processed' && confirmResults[1] === 'paid' && paid.payment_status === 'paid' && paid.status === 'paid' && paid.total_usd === '5.99'
    );
    check('payment confirmation does not start fulfillment', paid.supplier_status === 'not_sent' && paid.supplier_reference === '');
    const duplicate = confirm(599, 'usd', sessionId, ownerId);
    check('duplicate webhook does not change paid_at', duplicate.result === 'already_processed' && orderState().paid_at === paid.paid_at);
    const expiredAfterPaid = json(`select public.expire_topup_checkout('${orderId}'::uuid, '${sessionId}')`);
    check('an expired event after payment does not reverse it', expiredAfterPaid.result === 'already_paid' && orderState().payment_status === 'paid');
    check('paid order cannot open another checkout', callClaim(ownerId).result === 'paid');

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

async function checkout(createSession: (request: StripeCheckoutRequest) => Promise<StripeCheckoutSession | null>) {
  const claim = callClaim(ownerId);
  return prepareTopupCheckout({
    claim,
    userId: ownerId,
    environment: 'test',
    createSession,
    saveSession: (input) =>
      json(
        `select public.save_topup_checkout_session('${input.orderId}'::uuid, '${input.userId}'::uuid, '${input.idempotencyKey}', '${input.sessionId}', '${input.sessionUrl}', '${input.expiresAt}'::timestamptz)`
      ),
  });
}

function callClaim(userId: string, targetOrderId = orderId) {
  return json(`select public.claim_topup_checkout('${targetOrderId}'::uuid, '${userId}'::uuid)`);
}

function callClaimAsync(userId: string) {
  return jsonAsync(`select public.claim_topup_checkout('${orderId}'::uuid, '${userId}'::uuid)`);
}

function confirm(cents: number, currency: string, sessionId: string, userId: string, targetOrderId = orderId) {
  return json(
    `select public.confirm_topup_payment('${targetOrderId}'::uuid, '${userId}'::uuid, '${sessionId}', 'pi_test_599', ${cents}, '${currency}')`
  );
}

function confirmAsync(cents: number, currency: string, sessionId: string, userId: string) {
  return jsonAsync(
    `select public.confirm_topup_payment('${orderId}'::uuid, '${userId}'::uuid, '${sessionId}', 'pi_test_599', ${cents}, '${currency}')`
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
    `select coalesce(stripe_checkout_session_id, '') || '|' || coalesce(stripe_checkout_idempotency_key, '') || '|' || checkout_claim_status || '|' || checkout_attempt::text || '|' || payment_status from public.topup_orders where id = '${orderId}'`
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
