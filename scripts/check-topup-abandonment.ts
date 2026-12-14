import { abandonTopupOrder, type AbandonmentClaim } from '../supabase/functions/_shared/topupAbandonment.ts';
import type { PaymentIntentSnapshot, StripeLookup } from '../supabase/functions/_shared/paymentIntegrity.ts';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const orderId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const intentId = 'pi_synthetic';
const claim = (patch: Partial<AbandonmentClaim> = {}): AbandonmentClaim => ({
  result: 'claimed', order_id: orderId, payment_intent_id: intentId,
  checkout_attempt: 1, total_usd: '5.99', ...patch,
});
const intent = (status: string): PaymentIntentSnapshot => ({
  id: intentId, status, amount: 599, amountReceived: status === 'succeeded' ? 599 : 0, currency: 'usd',
  livemode: false, clientSecret: null,
  metadata: { target_type: 'topup_order', target_id: orderId, user_id: userId, environment: 'test' },
});
const ok = (value: PaymentIntentSnapshot): StripeLookup<PaymentIntentSnapshot> => ({ ok: true, value });

async function scenario(input: {
  claim?: AbandonmentClaim | null;
  stripeStatus?: string;
  cancelStatus?: string;
  failLookup?: boolean;
  failFinish?: boolean;
  confirmResult?: string | null;
}) {
  let canceled = 0;
  let finished = 0;
  let confirmed = 0;
  const result = await abandonTopupOrder({
    orderId, userId, environment: 'test',
    claim: async () => input.claim === undefined ? claim() : input.claim,
    finish: async () => { finished++; return input.failFinish ? null : { result: 'abandoned' }; },
    retrieve: async () => input.failLookup ? { ok: false, reason: 'unavailable' } : ok(intent(input.stripeStatus ?? 'requires_payment_method')),
    cancel: async () => { canceled++; return ok(intent(input.cancelStatus ?? 'canceled')); },
    confirm: async () => { confirmed++; return input.confirmResult === null ? null : { result: input.confirmResult ?? 'paid' }; },
  });
  return { result, canceled, finished, confirmed };
}

function check(name: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${name}: ${JSON.stringify(actual)}`);
  console.log(`PASS ${name}`);
}

check('unpaid order without intent', await scenario({ claim: claim({ payment_intent_id: null }) }), { result: 'abandoned', canceled: 0, finished: 1, confirmed: 0 });
check('cancelable intent', await scenario({}), { result: 'abandoned', canceled: 1, finished: 1, confirmed: 0 });
check('already canceled intent is idempotent', await scenario({ stripeStatus: 'canceled' }), { result: 'abandoned', canceled: 0, finished: 1, confirmed: 0 });
check('repeated abandonment is idempotent', await scenario({ claim: { result: 'abandoned' } }), { result: 'abandoned', canceled: 0, finished: 0, confirmed: 0 });
check('processing payment remains reserved', await scenario({ stripeStatus: 'processing' }), { result: 'processing', canceled: 0, finished: 0, confirmed: 0 });
check('successful payment reconciles', await scenario({ stripeStatus: 'succeeded' }), { result: 'payment_confirmed', canceled: 0, finished: 0, confirmed: 1 });
check('failed success reconciliation stays reserved', await scenario({ stripeStatus: 'succeeded', confirmResult: null }), { result: 'blocked', canceled: 0, finished: 0, confirmed: 1 });
check('unknown payment stays blocked', await scenario({ stripeStatus: 'unknown' }), { result: 'blocked', canceled: 0, finished: 0, confirmed: 0 });
check('unconfirmed Stripe cancellation blocked', await scenario({ cancelStatus: 'processing' }), { result: 'blocked', canceled: 1, finished: 0, confirmed: 0 });
check('Stripe lookup failure preserves order', await scenario({ failLookup: true }), { result: 'blocked', canceled: 0, finished: 0, confirmed: 0 });
check('finalization failure preserves local draft', await scenario({ failFinish: true }), { result: 'blocked', canceled: 1, finished: 1, confirmed: 0 });
check('unauthorized order rejected', await scenario({ claim: { result: 'forbidden' } }), { result: 'forbidden', canceled: 0, finished: 0, confirmed: 0 });
check('concurrent checkout claim blocked by reservation', await scenario({ claim: { result: 'blocked' } }), { result: 'blocked', canceled: 0, finished: 0, confirmed: 0 });
check('mismatched intent blocked', await abandonTopupOrder({
  orderId, userId, environment: 'test', claim: async () => claim(), finish: async () => ({ result: 'abandoned' }),
  retrieve: async () => ok({ ...intent('requires_payment_method'), metadata: { ...intent('requires_payment_method').metadata, target_id: 'wrong' } }),
  cancel: async () => ok(intent('canceled')),
  confirm: async () => ({ result: 'paid' }),
}), 'blocked');

let stripeStatus = 'requires_payment_method';
let finishUnavailable = true;
let cancelCalls = 0;
const recovery = {
  orderId, userId, environment: 'test' as const,
  claim: async () => claim(),
  retrieve: async () => ok(intent(stripeStatus)),
  cancel: async () => { cancelCalls++; stripeStatus = 'canceled'; return ok(intent(stripeStatus)); },
  finish: async () => finishUnavailable ? null : { result: 'abandoned' },
  confirm: async () => ({ result: 'paid' }),
};
check('canceled intent with failed finalization stays recoverable', await abandonTopupOrder(recovery), 'blocked');
finishUnavailable = false;
check('retry after app closes finalizes confirmed cancellation', await abandonTopupOrder(recovery), 'abandoned');
check('retry does not cancel Stripe twice', cancelCalls, 1);

let networkUnavailable = true;
const afterClaim = {
  ...recovery,
  retrieve: async () => { if (networkUnavailable) throw new Error('synthetic network failure'); return ok(intent('canceled')); },
};
check('network failure after claim keeps reservation', await abandonTopupOrder(afterClaim), 'blocked');
networkUnavailable = false;
check('customer retry after network recovery finalizes', await abandonTopupOrder(afterClaim), 'abandoned');

let processingStatus = 'processing';
const processingRecovery = { ...recovery, retrieve: async () => ok(intent(processingStatus)) };
check('processing payment blocks abandonment', await abandonTopupOrder(processingRecovery), 'processing');
processingStatus = 'succeeded';
check('processing then success confirms payment', await abandonTopupOrder(processingRecovery), 'payment_confirmed');
processingStatus = 'requires_payment_method';
check('processing then failure can cancel on retry', await abandonTopupOrder(processingRecovery), 'abandoned');

const container = 'boulio-abandonment-test-pg';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
const started = spawnSync('docker', ['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=sandbox', '-e', 'POSTGRES_DB=boulio_sandbox', 'postgres:17-alpine'], { encoding: 'utf8' });
if (started.status !== 0) throw new Error(`isolated PostgreSQL did not start: ${started.stderr}`);
try {
  function sql(query: string) {
    const result = spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-tA'], { input: query, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  }
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    const probe = spawnSync('docker', ['exec', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-tA', '-c', 'select 1'], { encoding: 'utf8' });
    if (probe.status === 0) { ready = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error('isolated PostgreSQL did not become ready');
  sql(`create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function auth.role() returns text language sql stable as $$ select 'anon'::text $$;
    create role authenticated; create role anon; create role service_role;`);
  const files = spawnSync('bash', ['-lc', 'ls supabase/migrations/*.sql | sort'], { cwd: root, encoding: 'utf8' }).stdout.trim().split('\n');
  for (const file of files) sql(readFileSync(join(root, file), 'utf8'));
  const otherId = '33333333-3333-4333-8333-333333333333';
  const secondOrderId = '44444444-4444-4444-8444-444444444444';
  const thirdOrderId = '55555555-5555-4555-8555-555555555555';
  const fourthOrderId = '66666666-6666-4666-8666-666666666666';
  sql(`insert into auth.users(id) values ('${userId}'), ('${otherId}');
    insert into public.topup_orders(id,user_id,carrier,product_type,product_name,recipient_phone,recipient_name,amount_usd,service_fee_usd,total_usd,status,payment_status)
    values ('${orderId}','${userId}','Natcom','airtime','Natcom $5','50937000000','Test',5,.99,5.99,'pending_payment','unpaid'),
           ('${secondOrderId}','${userId}','Natcom','airtime','Natcom $5','50937000000','Test',5,.99,5.99,'pending_payment','unpaid'),
           ('${thirdOrderId}','${userId}','Natcom','airtime','Natcom $5','50937000000','Test',5,.99,5.99,'pending_payment','unpaid'),
           ('${fourthOrderId}','${userId}','Natcom','airtime','Natcom $5','50937000000','Test',5,.99,5.99,'pending_payment','unpaid');`);
  const rpc = (name: string, id = orderId, owner = userId, extra = '') => JSON.parse(sql(`select public.${name}('${id}'::uuid,'${owner}'::uuid${extra});`));
  check('database rejects other customer', rpc('claim_topup_abandonment', orderId, otherId).result, 'forbidden');
  check('database claims unpaid order without intent', rpc('claim_topup_abandonment').result, 'claimed');
  check('concurrent checkout cannot initiate', rpc('claim_topup_checkout').result, 'not_payable');
  check('database finalizes unpaid order', rpc('finish_topup_abandonment', orderId, userId, ',0,null').result, 'abandoned');
  check('repeated database abandonment is idempotent', rpc('claim_topup_abandonment').result, 'abandoned');
  check('abandoned order cannot initiate payment', rpc('claim_topup_checkout').result, 'not_payable');
  check('abandoned order remains in history', sql(`select status||'|'||payment_status from public.topup_orders where id='${orderId}'`), 'cancelled|unpaid');

  sql(`update public.topup_orders set checkout_claim_status='open', checkout_attempt=1,
    stripe_checkout_idempotency_key='synthetic', stripe_payment_intent_id='${intentId}' where id='${secondOrderId}';`);
  const second = rpc('claim_topup_abandonment', secondOrderId);
  check('database reserves intent-backed order', second.result, 'claimed');
  check('reserved intent cannot be reused at checkout', rpc('claim_topup_checkout', secondOrderId).result, 'not_payable');
  check('finish rejects wrong intent', rpc('finish_topup_abandonment', secondOrderId, userId, ",1,'pi_other'").result, 'blocked');
  check('wrong intent leaves order intact', sql(`select status from public.topup_orders where id='${secondOrderId}'`), 'pending_payment');
  check('finish accepts verified canceled intent', rpc('finish_topup_abandonment', secondOrderId, userId, `,1,'${intentId}'`).result, 'abandoned');
  check('late success cannot mark abandoned order paid', rpc('confirm_topup_payment', secondOrderId, userId, `,null,'${intentId}',599,'usd'`).result, 'abandoned');
  check('late confirmation preserves history', sql(`select status||'|'||payment_status from public.topup_orders where id='${secondOrderId}'`), 'cancelled|unpaid');
  check('payment claim wins race before abandonment', rpc('claim_topup_checkout', thirdOrderId).result, 'create');
  check('in-flight payment creation blocks abandonment', rpc('claim_topup_abandonment', thirdOrderId).result, 'blocked');
  check('blocked abandonment leaves claim intact', sql(`select checkout_claim_status from public.topup_orders where id='${thirdOrderId}'`), 'creating');
  sql(`update public.topup_orders set checkout_claim_status='open', checkout_attempt=1,
    stripe_checkout_idempotency_key='synthetic_paid', stripe_payment_intent_id='pi_paid_recovery' where id='${fourthOrderId}';`);
  check('processing intent can enter abandonment reservation', rpc('claim_topup_abandonment', fourthOrderId).result, 'claimed');
  check('successful payment confirms while abandonment is reserved',
    rpc('confirm_topup_payment', fourthOrderId, userId, ",null,'pi_paid_recovery',599,'usd'").result, 'paid');
  check('confirmed payment is never abandoned', rpc('claim_topup_abandonment', fourthOrderId).result, 'blocked');
  check('payment status survives abandonment retry', sql(`select status||'|'||payment_status from public.topup_orders where id='${fourthOrderId}'`), 'paid|paid');
} finally {
  spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
}
