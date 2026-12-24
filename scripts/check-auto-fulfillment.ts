import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildDueBetaIntentQuery,
  classifyAutomaticIntentCompletion,
  evaluateInterruptedAutomaticIntent,
  executeAutomaticFirstSend,
  interpretIntentCompletionResult,
  isAutoFulfillmentBetaOrderAuthorized,
  isAutoFulfillmentEnabled,
  parseAutoFulfillmentBetaOrderIds,
  scheduleAutomaticFulfillment,
  shouldProcessAutoFulfillmentIntent,
  type AutomaticOrderSnapshot,
  type SupplierSendResult,
} from '../supabase/functions/_shared/autoFulfillment.ts';
import { canonicalExternalId, fulfillmentPreparationDecision } from '../supabase/functions/_shared/supplierRecovery.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const container = 'boulio-auto-fulfillment-pg';
const ownerId = '11111111-1111-4111-8111-111111111111';
const orderId = '88888888-8888-4888-8888-888888888888';
const failedOrderId = '99999999-9999-4999-8999-999999999999';
const historicalOrderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const betaOrderId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const externalId = canonicalExternalId(orderId);

let failed = 0;

function check(name: string, condition: boolean) {
  if (!condition) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

const eligible: AutomaticOrderSnapshot = {
  payment_status: 'paid',
  status: 'paid',
  supplier_status: 'not_sent',
  supplier_reference: null,
  recipient_phone: '50937000000',
  refunded_amount_usd: 0,
};

const paidFailed = {
  payment_status: 'paid',
  status: 'failed',
  supplier_status: 'failed',
  supplier_reference: canonicalExternalId(failedOrderId),
  recipient_phone: '50937000000',
  refunded_amount_usd: 0,
};

check('automation is disabled unless the value is exactly enabled',
  !isAutoFulfillmentEnabled(undefined) &&
    !isAutoFulfillmentEnabled('') &&
    !isAutoFulfillmentEnabled('disabled') &&
    !isAutoFulfillmentEnabled('true') &&
    !isAutoFulfillmentEnabled('Enabled') &&
    isAutoFulfillmentEnabled('enabled')
);

check('empty beta allowlist authorizes no orders', parseAutoFulfillmentBetaOrderIds('').size === 0 && !isAutoFulfillmentBetaOrderAuthorized(orderId, ''));
check(
  'beta allowlist authorizes only listed order ids',
  isAutoFulfillmentBetaOrderAuthorized(betaOrderId, `${betaOrderId}, ${orderId}`) &&
    !isAutoFulfillmentBetaOrderAuthorized(historicalOrderId, `${betaOrderId}`)
);

check('a paid unsent order is eligible for one automatic send', fulfillmentPreparationDecision(eligible, 'automatic').ready);
check('a failed historical order is not an automatic send', !fulfillmentPreparationDecision(paidFailed, 'automatic').ready);
check(
  'manual recovery still accepts that failed order',
  fulfillmentPreparationDecision(paidFailed, 'live_manual').ready && fulfillmentPreparationDecision(paidFailed, 'check_status').ready
);
check('an unpaid order is not an automatic send', !fulfillmentPreparationDecision({ ...eligible, payment_status: 'unpaid', status: 'pending_payment' }, 'automatic').ready);
check('a referenced order is not an automatic send', !fulfillmentPreparationDecision({ ...eligible, supplier_reference: externalId, supplier_status: 'pending' }, 'automatic').ready);
check('a completed order is not an automatic send', !fulfillmentPreparationDecision({ ...eligible, status: 'completed', supplier_status: 'successful', supplier_reference: externalId }, 'automatic').ready);

check(
  'disabled feature flag prevents automatic submission',
  shouldProcessAutoFulfillmentIntent({
    enabled: false,
    orderId: betaOrderId,
    betaAllowlist: betaOrderId,
    order: eligible,
  }).process === false
);

check(
  'unauthorized beta orders remain manual',
  shouldProcessAutoFulfillmentIntent({
    enabled: true,
    orderId: historicalOrderId,
    betaAllowlist: betaOrderId,
    order: eligible,
  }).reason === 'not_beta_authorized'
);

check(
  'refunded orders are blocked from automatic processing',
  shouldProcessAutoFulfillmentIntent({
    enabled: true,
    orderId: betaOrderId,
    betaAllowlist: betaOrderId,
    order: { ...eligible, payment_status: 'refunded', refunded_amount_usd: 5.99 },
  }).reason === 'blocked_refund' &&
    shouldProcessAutoFulfillmentIntent({
      enabled: true,
      orderId: betaOrderId,
      betaAllowlist: betaOrderId,
      order: { ...eligible, refunded_amount_usd: 1 },
    }).reason === 'blocked_refund'
);

check(
  'authorized paid unsent beta order can process',
  shouldProcessAutoFulfillmentIntent({
    enabled: true,
    orderId: betaOrderId,
    betaAllowlist: betaOrderId,
    order: eligible,
  }).process === true
);

check(
  'ambiguous supplier responses require review and are not retryable',
  classifyAutomaticIntentCompletion({ httpStatus: 502, code: 'FULFILLMENT_UNCONFIRMED' }).status === 'needs_review' &&
    classifyAutomaticIntentCompletion({ httpStatus: 502, code: 'FULFILLMENT_UNCONFIRMED' }).retryable === false &&
    classifyAutomaticIntentCompletion({ httpStatus: 200, code: 'ORDER_COMPLETED' }).status === 'completed'
);

{
  const fillerIds = Array.from({ length: 60 }, (_, index) =>
    `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
  );
  const allowlist = `${fillerIds.join(',')},${betaOrderId}`;
  const query = buildDueBetaIntentQuery({ betaAllowlist: allowlist, limit: 50 });
  check(
    'beta eligibility is applied before the database query limit',
    query.ok &&
      query.path.includes(`order_id=in.`) &&
      query.path.includes(encodeURIComponent(betaOrderId)) &&
      query.path.includes('limit=50') &&
      query.orderIds.includes(betaOrderId.toLowerCase()) &&
      query.orderIds.length === 61
  );
  check('empty beta allowlist yields no due-intent query', buildDueBetaIntentQuery({ betaAllowlist: '' }).ok === false);
}

{
  const withRef = evaluateInterruptedAutomaticIntent({
    ...eligible,
    status: 'processing',
    supplier_status: 'pending',
    supplier_reference: externalId,
  });
  const completed = evaluateInterruptedAutomaticIntent({
    ...eligible,
    status: 'completed',
    supplier_status: 'successful',
    supplier_reference: externalId,
  });
  const refunded = evaluateInterruptedAutomaticIntent({
    ...eligible,
    payment_status: 'refunded',
    refunded_amount_usd: 5.99,
    supplier_reference: externalId,
  });
  const fresh = evaluateInterruptedAutomaticIntent(eligible);
  check(
    'interrupted recovery preserves unresolved supplier claims as needs_review',
    withRef.action === 'mark' && withRef.status === 'needs_review' && withRef.code === 'EXISTING_SUPPLIER_CLAIM'
  );
  check(
    'interrupted recovery recognizes completed delivery without resending',
    completed.action === 'mark' && completed.status === 'completed'
  );
  check(
    'interrupted recovery cancels refunded orders without resending',
    refunded.action === 'mark' && refunded.status === 'cancelled'
  );
  check('interrupted recovery allows first-send only when unsent', fresh.action === 'submit_first_send');
}

check(
  'intent completion accepts only an explicit completed result',
  interpretIntentCompletionResult({ result: 'completed' }).accepted &&
    !interpretIntentCompletionResult({ result: 'claim_mismatch' }).accepted &&
    !interpretIntentCompletionResult(null).accepted
);

// Legacy helper still exists for explicit admin automatic actions / unit coverage of mode body.
const secret = 'admin-secret-must-not-appear';
const serviceRole = 'service-role-must-not-appear';
let fetches = 0;
const disabled = scheduleAutomaticFulfillment({
  enabled: false,
  confirmationResult: 'paid',
  targetType: 'topup_order',
  targetId: orderId,
  order: eligible,
  baseUrl: 'http://gateway:8000',
  serviceRoleKey: serviceRole,
  fulfillmentAdminSecret: secret,
  waitUntil: () => undefined,
  fetchImpl: () => {
    fetches += 1;
    return Promise.resolve(new Response('{}', { status: 200 }));
  },
});
check('legacy schedule helper still respects disabled flag', !disabled.scheduled && disabled.reason === 'disabled' && fetches === 0);

type StoredOrder = AutomaticOrderSnapshot & { id: string; payment_status: string; stripe_payment_intent_id: string };
function memoryOrder(): StoredOrder {
  return {
    id: orderId,
    ...eligible,
    stripe_payment_intent_id: 'pi_auto_test',
  };
}

async function runMemory(send: () => Promise<SupplierSendResult>) {
  const state = memoryOrder();
  let sends = 0;
  const result = await executeAutomaticFirstSend({
    order: state,
    externalId,
    claim: async () => {
      if (state.supplier_status !== 'not_sent' || state.supplier_reference) {
        return { ok: true, claimed: false };
      }
      state.supplier_status = 'processing';
      state.supplier_reference = externalId;
      state.status = 'processing';
      return { ok: true, claimed: true, supplierReference: externalId };
    },
    finalize: async (_id, update) => {
      state.status = update.orderStatus;
      state.supplier_status = update.supplierStatus;
      state.supplier_reference = update.supplierReference;
      return { ok: true, finalized: true };
    },
    send: async (reference) => {
      sends += 1;
      check('the supplier call uses the claimed reference', reference === externalId);
      return send();
    },
  });
  return { state, sends, result };
}

const delivered = await runMemory(async () => ({ kind: 'success' }));
check('one eligible order claims and calls the supplier once', delivered.sends === 1 && delivered.result.code === 'ORDER_COMPLETED' && delivered.state.payment_status === 'paid' && delivered.state.stripe_payment_intent_id === 'pi_auto_test');
const secondDelivered = await executeAutomaticFirstSend({
  order: delivered.state,
  externalId,
  claim: async () => {
    throw new Error('claim should not run');
  },
  finalize: async () => {
    throw new Error('finalize should not run');
  },
  send: async () => {
    throw new Error('supplier should not run');
  },
});
check('a fulfilled order is not sent again', !secondDelivered.supplierCalled && secondDelivered.code === 'FULFILLMENT_NOT_READY');

const ambiguous = await runMemory(async () => ({ kind: 'ambiguous', code: 'FULFILLMENT_UNCONFIRMED' }));
check('an unconfirmed supplier call stays pending and paid', ambiguous.sends === 1 && ambiguous.result.code === 'FULFILLMENT_UNCONFIRMED' && ambiguous.state.supplier_status === 'pending' && ambiguous.state.supplier_reference === externalId && ambiguous.state.payment_status === 'paid');
const retryAmbiguous = await executeAutomaticFirstSend({
  order: ambiguous.state,
  externalId,
  claim: async () => ({ ok: true, claimed: true, supplierReference: `${externalId}r2` }),
  finalize: async () => ({ ok: true, finalized: true }),
  send: async () => ({ kind: 'success' }),
});
check('an ambiguous order is not resent', !retryAmbiguous.supplierCalled && retryAmbiguous.code === 'FULFILLMENT_NOT_READY');

const rejected = await runMemory(async () => ({ kind: 'rejected', httpStatus: 422 }));
check('a supplier rejection keeps the payment paid', rejected.result.code === 'DTONE_HTTP_ERROR' && rejected.state.status === 'failed' && rejected.state.payment_status === 'paid' && rejected.state.stripe_payment_intent_id === 'pi_auto_test');
const rejectedAgain = await executeAutomaticFirstSend({
  order: rejected.state,
  externalId,
  claim: async () => ({ ok: true, claimed: true, supplierReference: `${externalId}r2` }),
  finalize: async () => ({ ok: true, finalized: true }),
  send: async () => ({ kind: 'success' }),
});
check('a failed order is not recovered automatically', !rejectedAgain.supplierCalled && rejectedAgain.code === 'FULFILLMENT_NOT_READY');

let concurrentSends = 0;
let claimed = false;
const concurrent = await Promise.all([0, 1].map(() => executeAutomaticFirstSend({
  order: memoryOrder(),
  externalId,
  claim: async () => {
    if (claimed) {
      return { ok: true, claimed: false };
    }
    claimed = true;
    return { ok: true, claimed: true, supplierReference: externalId };
  },
  finalize: async () => ({ ok: true, finalized: true }),
  send: async () => {
    concurrentSends += 1;
    return { kind: 'success' };
  },
})));
const concurrentCodes = concurrent.map((result) => result.code).sort();
check('two overlapping automatic calls send once', concurrentSends === 1 && concurrentCodes.join(',') === 'FULFILLMENT_ALREADY_CLAIMED,ORDER_COMPLETED');

const webhookSource = readFileSync(join(root, 'supabase/functions/stripe-webhook/index.ts'), 'utf8');
const fulfillmentSource = readFileSync(join(root, 'supabase/functions/fulfill-topup/index.ts'), 'utf8');
const adminSource = readFileSync(join(root, 'supabase/functions/admin-fulfillment-action/index.ts'), 'utf8');
const recoverySource = readFileSync(join(root, 'supabase/functions/_shared/supplierRecovery.ts'), 'utf8');
const routerSource = readFileSync(join(root, 'deploy/self-hosted/functions/main/index.ts'), 'utf8');
const loopSource = readFileSync(join(root, 'deploy/self-hosted/functions/main/auto-fulfillment-loop.ts'), 'utf8');
const composeSource = readFileSync(join(root, 'deploy/self-hosted/docker-compose.yml'), 'utf8');
const productionExample = readFileSync(join(root, 'deploy/self-hosted/.env.example'), 'utf8');
const sandboxExample = readFileSync(join(root, 'deploy/self-hosted/.env.sandbox.example'), 'utf8');
const activationDoc = readFileSync(join(root, 'docs/auto-fulfillment-activation.md'), 'utf8');
const automaticSource = readFileSync(join(root, 'supabase/functions/_shared/autoFulfillment.ts'), 'utf8');
const migration023 = readFileSync(join(root, 'supabase/migrations/20261212_000023_boulio_auto_fulfillment_intents.sql'), 'utf8');

check(
  'webhook confirms payment without waitUntil supplier dispatch',
  webhookSource.includes('confirm_topup_payment') &&
    webhookSource.includes('Durable fulfillment intent is enqueued inside confirm_topup_payment') &&
    !webhookSource.includes('schedulePaidTopupFulfillment') &&
    !webhookSource.includes('EdgeRuntime.waitUntil') &&
    !webhookSource.includes('fulfill-topup')
);
check('automatic submission reuses the first-send claim and does not recover', fulfillmentSource.includes('executeAutomaticFirstSend') && fulfillmentSource.includes('claim_topup_fulfillment') && !automaticSource.includes('recover_topup_fulfillment'));
check(
  'fulfill-topup automatic mode independently enforces automation authorization and fails closed',
  fulfillmentSource.includes('isAutomationAuthorized') &&
    fulfillmentSource.includes('BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS') &&
    fulfillmentSource.includes('BETA_ORDER_UNAUTHORIZED') &&
    fulfillmentSource.includes('mode === "automatic"') &&
    routerSource.includes("'BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS'") &&
    routerSource.slice(routerSource.indexOf("'fulfill-topup'"), routerSource.indexOf("'admin-fulfillment-action'")).includes(
      'BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS',
    ),
);
check('manual recovery remains available', fulfillmentSource.includes('claimSupplierRecovery') && fulfillmentSource.includes('recover_topup_fulfillment') && recoverySource.includes('if (recoverable)'));
check('the admin automatic action remains explicit and secret-gated', adminSource.includes("action === 'automatic'") && adminSource.includes('body.target_id.trim()'));
check(
  'the durable worker loop starts from main and defaults off',
  routerSource.includes('startAutoFulfillmentLoop') &&
    loopSource.includes('claim_topup_fulfillment_intent_for_order') &&
    loopSource.includes('buildDueBetaIntentQuery') &&
    loopSource.includes('p_claim_attempts') &&
    loopSource.includes('evaluateInterruptedAutomaticIntent') &&
    loopSource.includes('complete_rejected') &&
    loopSource.includes('mode: \'automatic\'') &&
    composeSource.includes('BOULIO_AUTO_FULFILLMENT: ${BOULIO_AUTO_FULFILLMENT:-disabled}') &&
    composeSource.includes('BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS: ${BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS:-}') &&
    productionExample.includes('BOULIO_AUTO_FULFILLMENT=disabled') &&
    productionExample.includes('BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS=') &&
    sandboxExample.includes('BOULIO_AUTO_FULFILLMENT=disabled') &&
    activationDoc.includes('Rollback')
);
check(
  'migration creates one intent per order and enqueues on confirm',
  migration023.includes('create table if not exists public.topup_fulfillment_intents') &&
    migration023.includes('enqueue_topup_fulfillment_intent') &&
    migration023.includes('claim_topup_fulfillment_intent_for_order') &&
    migration023.includes('p_claim_attempts') &&
    migration023.includes('claim_mismatch') &&
    migration023.includes('v_intent := public.enqueue_topup_fulfillment_intent(p_order_id)')
);

const webhookMatch = routerSource.match(
  /'stripe-webhook':\s*\[([\s\S]*?)\]/,
);
check('webhook environment allowlist exists', Boolean(webhookMatch));
const webhookAllowlist = webhookMatch?.[1] ?? '';
check(
  'the webhook no longer receives fulfillment secrets or auto-fulfillment flag',
  !webhookAllowlist.includes('FULFILLMENT_ADMIN_SECRET') &&
    !webhookAllowlist.includes('BOULIO_AUTO_FULFILLMENT') &&
    !webhookAllowlist.includes('DTONE_API_PASSWORD') &&
    !webhookAllowlist.includes('DTONE_API_USERNAME')
);

spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
const started = spawnSync(
  'docker',
  ['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=sandbox', '-e', 'POSTGRES_DB=postgres', 'postgres:17-alpine'],
  { encoding: 'utf8' }
);
check('automatic fulfillment database started', started.status === 0);

function psql(sql: string) {
  return spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA'], {
    input: sql,
    encoding: 'utf8',
  });
}

function psqlAsync(sql: string) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA']);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.write(sql);
    child.stdin.end();
  });
}

if (started.status === 0) {
  try {
    let stable = 0;
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const probe = psql('select 1');
      stable = probe.status === 0 && probe.stdout.trim() === '1' ? stable + 1 : 0;
      if (stable >= 3) {
        ready = true;
        break;
      }
      spawnSync('sleep', ['0.4']);
    }
    check('automatic fulfillment database accepted connections', ready);
    if (ready) {
      const bootstrap = psql(`
        create schema if not exists auth;
        create table if not exists auth.users (id uuid primary key);
        create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
        create or replace function auth.role() returns text language sql stable as $$ select 'anon'::text $$;
        create or replace function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
        do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
        do $$ begin create role anon; exception when duplicate_object then null; end $$;
        do $$ begin create role service_role; exception when duplicate_object then null; end $$;
      `);
      check('automatic fulfillment auth bootstrap applies', bootstrap.status === 0);
      const migrations = spawnSync('bash', ['-lc', 'ls supabase/migrations/*.sql | sort'], { cwd: root, encoding: 'utf8' });
      let migrationsOk = bootstrap.status === 0;
      for (const file of migrations.stdout.trim().split('\n')) {
        const applied = spawnSync(
          'docker',
          ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'],
          { cwd: root, input: readFileSync(join(root, file)), encoding: 'utf8' }
        );
        if (applied.status !== 0) {
          console.error(applied.stderr);
          migrationsOk = false;
          break;
        }
      }
      check('migrations including durable auto-fulfillment intents apply', migrationsOk && migrations.stdout.includes('000023_boulio_auto_fulfillment_intents'));
      if (migrationsOk) {
        const seeded = psql(`
          insert into auth.users (id) values ('${ownerId}');
          insert into public.topup_orders (
            id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
            amount_usd, service_fee_usd, total_usd, status, payment_status, supplier_status,
            stripe_checkout_session_id, stripe_payment_intent_id
          ) values
            ('${orderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test', 5.00, 0.99, 5.99, 'pending_payment', 'pending', 'not_sent', 'cs_auto', 'pi_auto'),
            ('${failedOrderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test', 5.00, 0.99, 5.99, 'failed', 'paid', 'failed', 'cs_failed', 'pi_failed'),
            ('${historicalOrderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test', 5.00, 0.99, 5.99, 'paid', 'paid', 'not_sent', 'cs_hist', 'pi_hist');
          update public.topup_orders set supplier_reference = '${canonicalExternalId(failedOrderId)}', paid_at = '2026-12-10T05:00:00Z' where id = '${failedOrderId}';
          update public.topup_orders set paid_at = '2026-12-01T05:00:00Z' where id = '${historicalOrderId}';
        `);
        check('orders can be seeded for intent tests', seeded.status === 0);

        const firstConfirm = psql(`select public.confirm_topup_payment('${orderId}'::uuid, '${ownerId}'::uuid, 'cs_auto', 'pi_auto', 599, 'usd')::text;`);
        const intentAfterPaid = psql(`select status from public.topup_fulfillment_intents where order_id = '${orderId}';`).stdout.trim();
        check(
          'successful payment produces one eligible fulfillment job',
          firstConfirm.status === 0 &&
            firstConfirm.stdout.includes('"result": "paid"') &&
            intentAfterPaid === 'pending'
        );

        const duplicateConfirm = psql(`select public.confirm_topup_payment('${orderId}'::uuid, '${ownerId}'::uuid, 'cs_auto', 'pi_auto', 599, 'usd')::text;`);
        const intentCount = psql(`select count(*) from public.topup_fulfillment_intents where order_id = '${orderId}';`).stdout.trim();
        check(
          'duplicate webhooks do not create duplicate jobs',
          duplicateConfirm.stdout.includes('already_processed') && intentCount === '1'
        );

        const historicalIntent = psql(`select count(*) from public.topup_fulfillment_intents where order_id = '${historicalOrderId}';`).stdout.trim();
        check('historical paid orders are not automatically submitted via new intents', historicalIntent === '0');

        const enqueueAgain = psql(`select public.enqueue_topup_fulfillment_intent('${orderId}'::uuid)::text;`).stdout.trim();
        check('enqueue is idempotent', enqueueAgain.includes('already_enqueued'));

        const refundOrderId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
        const refundedSeed = psql(`
          insert into public.topup_orders (
            id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
            amount_usd, service_fee_usd, total_usd, status, payment_status, supplier_status,
            stripe_payment_intent_id, paid_at, refunded_amount_usd
          ) values (
            '${refundOrderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test',
            5.00, 0.99, 5.99, 'paid', 'paid', 'not_sent', 'pi_refund_block', now(), 1.00
          );
          select public.enqueue_topup_fulfillment_intent('${refundOrderId}'::uuid)::text;
        `);
        check('partially refunded orders are blocked from new enqueue', refundedSeed.stdout.includes('blocked_refund'));

        const claimA = await psqlAsync(`select order_id::text from public.claim_topup_fulfillment_intent_for_order('${orderId}'::uuid, 300);`);
        const claimB = await psqlAsync(`select order_id::text from public.claim_topup_fulfillment_intent_for_order('${orderId}'::uuid, 300);`);
        const claimedIds = [claimA.stdout.trim(), claimB.stdout.trim()].filter(Boolean).sort();
        check('concurrent intent claims return one winner', claimedIds.join(',') === orderId);

        const resetIntent = psql(`
          update public.topup_fulfillment_intents
          set status = 'pending', claimed_at = null, attempts = 0, completed_at = null
          where order_id = '${orderId}';
          update public.topup_orders
          set status = 'paid', supplier_status = 'not_sent', supplier_reference = null, refunded_amount_usd = 0
          where id = '${orderId}';
        `);
        check('intent can be reset for supplier claim race', resetIntent.status === 0);

        const parallel = await Promise.all([
          psqlAsync(`select count(*) from public.claim_topup_fulfillment('${orderId}'::uuid, '${externalId}');`),
          psqlAsync(`select count(*) from public.claim_topup_fulfillment('${orderId}'::uuid, '${externalId}');`),
        ]);
        const counts = parallel.map((result) => result.stdout.trim()).sort();
        const claimedState = psql(`select payment_status || '|' || stripe_payment_intent_id || '|' || supplier_status || '|' || supplier_reference from public.topup_orders where id = '${orderId}'`).stdout.trim();
        check('concurrent manual and automatic fulfillment cannot duplicate delivery', counts.join(',') === '0,1' && claimedState === `paid|pi_auto|processing|${externalId}`);

        const stalePrepare = psql(`
          update public.topup_fulfillment_intents
          set status = 'processing', claimed_at = now() - interval '10 minutes', attempts = 1, completed_at = null, last_error = null, response_code = null
          where order_id = '${orderId}';
        `);
        const reclaim = psql(`
          select order_id::text || '|' || attempts::text
          from public.claim_topup_fulfillment_intent_for_order('${orderId}'::uuid, 300);
        `);
        const afterReclaim = psql(`
          select status || '|' || attempts::text from public.topup_fulfillment_intents where order_id = '${orderId}';
        `).stdout.trim();
        check(
          'worker restart can reclaim stale processing jobs with a new claim token',
          stalePrepare.status === 0 && afterReclaim === 'processing|2'
        );

        const ownedComplete = psql(`
          select public.complete_topup_fulfillment_intent('${orderId}'::uuid, 2, 'needs_review', 'EXISTING_SUPPLIER_CLAIM', 'held')::text;
        `).stdout.trim();
        check(
          'completion requires the current claim token',
          ownedComplete.includes('"result": "completed"') && ownedComplete.includes('needs_review')
        );

        const staleOverwrite = psql(`
          update public.topup_fulfillment_intents
          set status = 'processing', attempts = 3, claimed_at = now(), completed_at = null
          where order_id = '${orderId}';
          select public.complete_topup_fulfillment_intent('${orderId}'::uuid, 2, 'completed', 'STALE', 'stale worker')::text;
        `).stdout.trim();
        const stillOwned = psql(`
          select status || '|' || attempts::text from public.topup_fulfillment_intents where order_id = '${orderId}';
        `).stdout.trim();
        check(
          'an expired worker cannot overwrite a newer claim result',
          staleOverwrite.includes('claim_mismatch') && stillOwned === 'processing|3'
        );

        const newerComplete = psql(`
          select public.complete_topup_fulfillment_intent('${orderId}'::uuid, 3, 'needs_review', 'EXISTING_SUPPLIER_CLAIM', 'ok')::text;
        `).stdout.trim();
        check('rejected completion attempts are explicit claim_mismatch until the owner completes', newerComplete.includes('"result": "completed"'));

        const interruptedOrderId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        const interrupted = psql(`
          insert into public.topup_orders (
            id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
            amount_usd, service_fee_usd, total_usd, status, payment_status, supplier_status,
            supplier_reference, stripe_payment_intent_id, paid_at
          ) values (
            '${interruptedOrderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test',
            5.00, 0.99, 5.99, 'processing', 'paid', 'pending', 'bt_interrupted', 'pi_interrupted', now()
          );
          insert into public.topup_fulfillment_intents(order_id, status, attempts, claimed_at)
          values ('${interruptedOrderId}', 'processing', 1, now() - interval '10 minutes');
          select order_id::text || '|' || attempts::text
          from public.claim_topup_fulfillment_intent_for_order('${interruptedOrderId}'::uuid, 300);
        `);
        const interruptedClaim = interrupted.stdout.trim().split('\n').pop() ?? '';
        const interruptedToken = Number(interruptedClaim.split('|')[1] ?? '0');
        const interruptedDecision = evaluateInterruptedAutomaticIntent({
          payment_status: 'paid',
          status: 'processing',
          supplier_status: 'pending',
          supplier_reference: 'bt_interrupted',
          recipient_phone: '50937000000',
          refunded_amount_usd: 0,
        });
        const interruptedComplete = psql(`
          select public.complete_topup_fulfillment_intent(
            '${interruptedOrderId}'::uuid,
            ${interruptedToken},
            'needs_review',
            'EXISTING_SUPPLIER_CLAIM',
            'held for check status'
          )::text;
        `).stdout.trim();
        const interruptedState = psql(`
          select status || '|' || coalesce(response_code, '') from public.topup_fulfillment_intents where order_id = '${interruptedOrderId}';
        `).stdout.trim();
        const interruptedOrder = psql(`
          select supplier_reference from public.topup_orders where id = '${interruptedOrderId}';
        `).stdout.trim();
        check(
          'interrupted supplier submission is marked needs_review without clearing the supplier reference',
          interrupted.status === 0 &&
            interruptedDecision.action === 'mark' &&
            interruptedDecision.status === 'needs_review' &&
            interruptedComplete.includes('"result": "completed"') &&
            interruptedState === 'needs_review|EXISTING_SUPPLIER_CLAIM' &&
            interruptedOrder === 'bt_interrupted'
        );

        const failedClaim = psql(`select count(*) from public.claim_topup_fulfillment('${failedOrderId}'::uuid, '${canonicalExternalId(failedOrderId)}r2');`);
        check('a failed order cannot be claimed as a first send', failedClaim.stdout.trim() === '0');

        const finalized = psql(`select count(*) from public.finalize_topup_fulfillment('${orderId}'::uuid, 'failed', 'failed', '${externalId}');`);
        const finalizedState = psql(`select payment_status || '|' || status || '|' || supplier_status || '|' || stripe_payment_intent_id from public.topup_orders where id = '${orderId}'`).stdout.trim();
        check('a supplier failure does not reverse the payment', finalized.stdout.trim() === '1' && finalizedState === 'paid|failed|failed|pi_auto');
      }
    }
  } finally {
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  }
}

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log('automatic fulfillment checks passed');
