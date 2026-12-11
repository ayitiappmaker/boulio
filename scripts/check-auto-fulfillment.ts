import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AUTO_FULFILLMENT_DISPATCH_FAILURE,
  executeAutomaticFirstSend,
  isAutoFulfillmentEnabled,
  scheduleAutomaticFulfillment,
  type AutomaticOrderSnapshot,
  type SupplierSendResult,
} from '../supabase/functions/_shared/autoFulfillment.ts';
import { canonicalExternalId, fulfillmentPreparationDecision } from '../supabase/functions/_shared/supplierRecovery.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const container = 'boulio-auto-fulfillment-pg';
const ownerId = '11111111-1111-4111-8111-111111111111';
const orderId = '88888888-8888-4888-8888-888888888888';
const failedOrderId = '99999999-9999-4999-8999-999999999999';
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
};

const paidFailed = {
  payment_status: 'paid',
  status: 'failed',
  supplier_status: 'failed',
  supplier_reference: canonicalExternalId(failedOrderId),
  recipient_phone: '50937000000',
};

check('automation is disabled unless the value is exactly enabled',
  !isAutoFulfillmentEnabled(undefined) &&
    !isAutoFulfillmentEnabled('') &&
    !isAutoFulfillmentEnabled('disabled') &&
    !isAutoFulfillmentEnabled('true') &&
    !isAutoFulfillmentEnabled('Enabled') &&
    isAutoFulfillmentEnabled('enabled')
);

check('a paid unsent order is eligible for one automatic send', fulfillmentPreparationDecision(eligible, 'automatic').ready);
check('a failed historical order is not an automatic send', !fulfillmentPreparationDecision(paidFailed, 'automatic').ready);
check(
  'manual recovery still accepts that failed order',
  fulfillmentPreparationDecision(paidFailed, 'live_manual').ready && fulfillmentPreparationDecision(paidFailed, 'check_status').ready
);
check('an unpaid order is not an automatic send', !fulfillmentPreparationDecision({ ...eligible, payment_status: 'unpaid', status: 'pending_payment' }, 'automatic').ready);
check('a referenced order is not an automatic send', !fulfillmentPreparationDecision({ ...eligible, supplier_reference: externalId, supplier_status: 'pending' }, 'automatic').ready);
check('an ambiguous processing order is not an automatic send', !fulfillmentPreparationDecision({ ...eligible, status: 'processing', supplier_status: 'processing', supplier_reference: externalId }, 'automatic').ready);
check('a completed order is not an automatic send', !fulfillmentPreparationDecision({ ...eligible, status: 'completed', supplier_status: 'successful', supplier_reference: externalId }, 'automatic').ready);

const secret = 'admin-secret-must-not-appear';
const serviceRole = 'service-role-must-not-appear';
let fetches = 0;
let pending: Promise<unknown> | null = null;
const disabled = scheduleAutomaticFulfillment({
  enabled: false,
  confirmationResult: 'paid',
  targetType: 'topup_order',
  targetId: orderId,
  order: eligible,
  baseUrl: 'http://gateway:8000',
  serviceRoleKey: serviceRole,
  fulfillmentAdminSecret: secret,
  waitUntil: (task) => {
    pending = task;
  },
  fetchImpl: () => {
    fetches += 1;
    return Promise.resolve(new Response('{}', { status: 200 }));
  },
});
check('a disabled flag does not dispatch', !disabled.scheduled && disabled.reason === 'disabled' && fetches === 0 && pending === null);

for (const result of ['already_processed', 'amount_mismatch', 'currency_mismatch', 'intent_mismatch']) {
  const decision = scheduleAutomaticFulfillment({
    enabled: true,
    confirmationResult: result,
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
  check(`confirmation ${result} does not dispatch`, !decision.scheduled && fetches === 0);
}

const dataRequest = scheduleAutomaticFulfillment({
  enabled: true,
  confirmationResult: 'paid',
  targetType: 'data_request',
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
check('a data request payment does not dispatch', !dataRequest.scheduled && dataRequest.reason === 'not_topup' && fetches === 0);

let preconfirmFetches = 0;
const preconfirm = scheduleAutomaticFulfillment({
  enabled: true,
  confirmationResult: 'paid',
  targetType: 'topup_order',
  targetId: orderId,
  order: { ...eligible, payment_status: 'unpaid', status: 'pending_payment' },
  baseUrl: 'http://gateway:8000',
  serviceRoleKey: serviceRole,
  fulfillmentAdminSecret: secret,
  waitUntil: () => undefined,
  fetchImpl: () => {
    preconfirmFetches += 1;
    return Promise.resolve(new Response('{}', { status: 200 }));
  },
});
check('the unpaid snapshot recorded before confirmation still dispatches after result paid', preconfirm.scheduled && preconfirmFetches === 1);

const ineligible = scheduleAutomaticFulfillment({
  enabled: true,
  confirmationResult: 'paid',
  targetType: 'topup_order',
  targetId: failedOrderId,
  order: paidFailed,
  baseUrl: 'http://gateway:8000',
  serviceRoleKey: serviceRole,
  fulfillmentAdminSecret: secret,
  waitUntil: () => undefined,
  fetchImpl: () => {
    fetches += 1;
    return Promise.resolve(new Response('{}', { status: 200 }));
  },
});
check('a failed historical order is not dispatched', !ineligible.scheduled && ineligible.reason === 'not_eligible' && fetches === 0);

let releaseFetch: (response: Response) => void = () => undefined;
let capturedBody = '';
const logs: string[] = [];
const beforeSchedule = { ...eligible };
const scheduled = scheduleAutomaticFulfillment({
  enabled: true,
  confirmationResult: 'paid',
  targetType: 'topup_order',
  targetId: orderId,
  order: eligible,
  baseUrl: 'http://gateway:8000/',
  serviceRoleKey: serviceRole,
  fulfillmentAdminSecret: secret,
  waitUntil: (task) => {
    pending = task;
  },
  fetchImpl: (_url, init) => {
    fetches += 1;
    capturedBody = String(init?.body ?? '');
    return new Promise((resolve) => {
      releaseFetch = resolve;
    });
  },
  log: (message) => logs.push(message),
});
check(
  'the first paid confirmation schedules one request before that request finishes',
  scheduled.scheduled && fetches === 1 && pending !== null && capturedBody.includes(`"target_id":"${orderId}"`) && capturedBody.includes('"mode":"automatic"') && !capturedBody.includes(secret)
);
check('scheduling does not change the paid order', JSON.stringify(beforeSchedule) === JSON.stringify(eligible));
releaseFetch(new Response(JSON.stringify({ password: secret, token: serviceRole }), { status: 200 }));
await pending;
check('a completed dispatch log does not include credentials or the response body', logs.length === 0);

const failureLogs: string[] = [];
let failureTask: Promise<unknown> | null = null;
const snapshot = { ...eligible, payment_status: 'paid' };
const lost = scheduleAutomaticFulfillment({
  enabled: true,
  confirmationResult: 'paid',
  targetType: 'topup_order',
  targetId: orderId,
  order: snapshot,
  baseUrl: 'http://gateway:8000',
  serviceRoleKey: serviceRole,
  fulfillmentAdminSecret: secret,
  waitUntil: (task) => {
    failureTask = task;
  },
  fetchImpl: () => Promise.reject(new Error(`Bearer ${serviceRole} ${secret}`)),
  log: (message) => failureLogs.push(message),
});
await failureTask;
check(
  'a lost dispatch stays a fixed log and leaves the order paid',
  lost.scheduled && failureLogs.length === 1 && failureLogs[0] === AUTO_FULFILLMENT_DISPATCH_FAILURE && !failureLogs[0].includes(secret) && !failureLogs[0].includes(serviceRole) && snapshot.payment_status === 'paid' && snapshot.supplier_status === 'not_sent' && snapshot.supplier_reference === null
);

let missingFetches = 0;
const missingRuntime = scheduleAutomaticFulfillment({
  enabled: true,
  confirmationResult: 'paid',
  targetType: 'topup_order',
  targetId: orderId,
  order: eligible,
  baseUrl: 'http://gateway:8000',
  serviceRoleKey: serviceRole,
  fulfillmentAdminSecret: secret,
  waitUntil: undefined as unknown as (task: Promise<unknown>) => void,
  fetchImpl: () => {
    missingFetches += 1;
    return Promise.resolve(new Response('{}', { status: 200 }));
  },
  log: (message) => failureLogs.push(message),
});
check('a missing waitUntil does not start a supplier dispatch', !missingRuntime.scheduled && missingRuntime.reason === 'dispatch_failed' && missingFetches === 0);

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

const explicit = await executeAutomaticFirstSend({
  order: { id: orderId, ...eligible },
  externalId,
  claim: async (id) => {
    check('the explicit action claims only the requested order', id === orderId);
    return { ok: true, claimed: true, supplierReference: externalId };
  },
  finalize: async () => ({ ok: true, finalized: true }),
  send: async () => ({ kind: 'pending' }),
});
check('an explicit first send can leave the supplier pending', explicit.supplierCalled && explicit.code === 'SUPPLIER_PENDING' && explicit.supplierReference === externalId);

const webhookSource = readFileSync(join(root, 'supabase/functions/stripe-webhook/index.ts'), 'utf8');
const fulfillmentSource = readFileSync(join(root, 'supabase/functions/fulfill-topup/index.ts'), 'utf8');
const adminSource = readFileSync(join(root, 'supabase/functions/admin-fulfillment-action/index.ts'), 'utf8');
const recoverySource = readFileSync(join(root, 'supabase/functions/_shared/supplierRecovery.ts'), 'utf8');
const routerSource = readFileSync(join(root, 'deploy/self-hosted/functions/main/index.ts'), 'utf8');
const composeSource = readFileSync(join(root, 'deploy/self-hosted/docker-compose.yml'), 'utf8');
const productionExample = readFileSync(join(root, 'deploy/self-hosted/.env.example'), 'utf8');
const sandboxExample = readFileSync(join(root, 'deploy/self-hosted/.env.sandbox.example'), 'utf8');
const topupScreen = readFileSync(join(root, 'src/app/topup.tsx'), 'utf8');
const publicData = readFileSync(join(root, 'src/lib/publicData.ts'), 'utf8');
const automaticSource = readFileSync(join(root, 'supabase/functions/_shared/autoFulfillment.ts'), 'utf8');

check('webhook returns before the background dispatch', !webhookSource.includes('await schedulePaidTopupFulfillment') && webhookSource.includes('EdgeRuntime.waitUntil'));
check('webhook does not scan orders or name the sandbox order', !webhookSource.includes('ee3cf607') && !webhookSource.includes('supplier_status=eq.'));
check('automatic submission reuses the first-send claim and does not recover', fulfillmentSource.includes('executeAutomaticFirstSend') && fulfillmentSource.includes('claim_topup_fulfillment') && !automaticSource.includes('recover_topup_fulfillment'));
check('manual recovery remains available', fulfillmentSource.includes('claimSupplierRecovery') && fulfillmentSource.includes('recover_topup_fulfillment') && recoverySource.includes('if (recoverable)'));
check('the admin action is one explicit order and has no catalog diagnostics', adminSource.includes("action === 'automatic'") && adminSource.includes('body.target_id.trim()') && !adminSource.includes('ee3cf607') && !topupScreen.includes('BOULIO_CATALOG_DEBUG') && !publicData.includes('BOULIO_CATALOG_DEBUG'));
check(
  'the flag reaches the webhook, fulfillment, and admin workers and defaults off',
  routerSource.includes("'BOULIO_AUTO_FULFILLMENT'") &&
    composeSource.includes('BOULIO_AUTO_FULFILLMENT: ${BOULIO_AUTO_FULFILLMENT:-disabled}') &&
    composeSource.includes('supabase/edge-runtime:v1.79.2') &&
    productionExample.includes('BOULIO_AUTO_FULFILLMENT=disabled') &&
    sandboxExample.includes('BOULIO_AUTO_FULFILLMENT=disabled')
);
const webhookAllowlist = routerSource.slice(routerSource.indexOf("'stripe-webhook'"), routerSource.indexOf("'fulfill-topup'"));
check(
  'the webhook receives the fulfillment secret and not DT One credentials',
  webhookAllowlist.includes('FULFILLMENT_ADMIN_SECRET') && webhookAllowlist.includes('BOULIO_AUTO_FULFILLMENT') && !webhookAllowlist.includes('DTONE_API_PASSWORD') && !webhookAllowlist.includes('DTONE_API_USERNAME')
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
      check('existing migrations apply without a new automatic-fulfillment migration', migrationsOk && !migrations.stdout.includes('auto_fulfillment'));
      if (migrationsOk) {
        const seeded = psql(`
          insert into auth.users (id) values ('${ownerId}');
          insert into public.topup_orders (
            id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
            amount_usd, service_fee_usd, total_usd, status, payment_status, supplier_status
          ) values
            ('${orderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test', 5.00, 0.99, 5.99, 'paid', 'paid', 'not_sent'),
            ('${failedOrderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test', 5.00, 0.99, 5.99, 'failed', 'paid', 'failed');
          update public.topup_orders set stripe_payment_intent_id = 'pi_auto', paid_at = '2026-12-10T05:00:00Z' where id = '${orderId}';
          update public.topup_orders set supplier_reference = '${canonicalExternalId(failedOrderId)}', stripe_payment_intent_id = 'pi_failed', paid_at = '2026-12-10T05:00:00Z' where id = '${failedOrderId}';
        `);
        check('paid unsent and failed orders can be seeded', seeded.status === 0);
        const parallel = await Promise.all([
          psqlAsync(`select count(*) from public.claim_topup_fulfillment('${orderId}'::uuid, '${externalId}');`),
          psqlAsync(`select count(*) from public.claim_topup_fulfillment('${orderId}'::uuid, '${externalId}');`),
        ]);
        const counts = parallel.map((result) => result.stdout.trim()).sort();
        const claimedState = psql(`select payment_status || '|' || stripe_payment_intent_id || '|' || supplier_status || '|' || supplier_reference from public.topup_orders where id = '${orderId}'`).stdout.trim();
        check('concurrent first-send claims create one supplier reference', counts.join(',') === '0,1' && claimedState === `paid|pi_auto|processing|${externalId}`);
        const failedClaim = psql(`select count(*) from public.claim_topup_fulfillment('${failedOrderId}'::uuid, '${canonicalExternalId(failedOrderId)}r2');`);
        const failedState = psql(`select payment_status || '|' || supplier_status || '|' || supplier_reference || '|' || stripe_payment_intent_id from public.topup_orders where id = '${failedOrderId}'`).stdout.trim();
        check('a failed order cannot be claimed as a first send', failedClaim.stdout.trim() === '0' && failedState === `paid|failed|${canonicalExternalId(failedOrderId)}|pi_failed`);
        const finalized = psql(`select count(*) from public.finalize_topup_fulfillment('${orderId}'::uuid, 'failed', 'failed', '${externalId}');`);
        const finalizedState = psql(`select payment_status || '|' || status || '|' || supplier_status || '|' || stripe_payment_intent_id from public.topup_orders where id = '${orderId}'`).stdout.trim();
        check('a supplier failure does not reverse the payment', finalized.stdout.trim() === '1' && finalizedState === 'paid|failed|failed|pi_auto');
        const audit = psql(`
          insert into public.fulfillment_action_logs (action, target_id, order_status_before, supplier_status_before, order_status_after, supplier_status_after, ok, response_code, supplier_reference)
          values ('automatic', '${orderId}', 'paid', 'not_sent', 'failed', 'failed', false, 'DTONE_HTTP_ERROR', '${externalId}')
          returning action || '|' || coalesce(admin_user_id::text, 'none');
        `);
        check('an automatic attempt can be stored without an admin user', audit.status === 0 && audit.stdout.trim().startsWith('automatic|none'));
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
