import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  canonicalExternalId,
  dtOneErrorCodes,
  fulfillmentPreparationDecision,
  hasDtOneErrorCode,
  interpretSupplierLookup,
  nextRejectedSupplierReference,
  reconciliationUpdate,
  supplierRetryDecision,
  DTONE_EXTERNAL_ID_ALREADY_USED_CODE,
  DTONE_TRANSACTION_NOT_FOUND_CODE,
} from '../supabase/functions/_shared/supplierRecovery.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const container = 'boulio-fulfillment-recovery-pg';
const ownerId = '11111111-1111-4111-8111-111111111111';
const orderId = '33333333-3333-4333-8333-333333333333';
const rejectedOrderId = '55555555-5555-4555-8555-555555555555';
const unpaidOrderId = '66666666-6666-4666-8666-666666666666';
const reconcileOrderId = '77777777-7777-4777-8777-777777777777';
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

function transaction(statusClass: string, statusMessage = statusClass, id = externalId) {
  return {
    id: 2239243424,
    external_id: id,
    status: {
      class: { id: 7, message: statusClass },
      id: 70000,
      message: statusMessage,
    },
  };
}

const paidFailed = {
  payment_status: 'paid',
  status: 'failed',
  supplier_status: 'failed',
  supplier_reference: externalId,
  recipient_phone: '50937000000',
};

check('canonical external id stays within DT One limit', externalId.startsWith('bt_') && externalId.length <= 40);
check(
  'failed paid order can be reconciled',
  fulfillmentPreparationDecision(paidFailed, 'check_status').ready &&
    fulfillmentPreparationDecision(paidFailed, 'live_manual').ready
);
check('dry run does not treat a failed order as a first send', !fulfillmentPreparationDecision(paidFailed, 'dry_run').ready);
check(
  'unpaid orders cannot initiate supplier fulfillment',
  !fulfillmentPreparationDecision({ ...paidFailed, payment_status: 'unpaid' }, 'live_manual').ready &&
    !fulfillmentPreparationDecision({ ...paidFailed, payment_status: 'unpaid' }, 'automatic').ready &&
    !fulfillmentPreparationDecision({ ...paidFailed, payment_status: 'unpaid', status: 'pending_payment', supplier_status: 'not_sent', supplier_reference: null }, 'dry_run').ready
);

check(
  'existing supplier references permit unpaid or refunded status reconciliation',
  fulfillmentPreparationDecision({ ...paidFailed, payment_status: 'unpaid' }, 'check_status').ready &&
    fulfillmentPreparationDecision({ ...paidFailed, payment_status: 'refunded' }, 'check_status').ready
);

check(
  'status reconciliation requires an existing supplier reference',
  !fulfillmentPreparationDecision({ ...paidFailed, payment_status: 'unpaid', supplier_reference: null }, 'check_status').ready
);
check(
  'completed supplier delivery stays blocked',
  !fulfillmentPreparationDecision({ ...paidFailed, status: 'completed', supplier_status: 'successful' }, 'check_status').ready &&
    !fulfillmentPreparationDecision({ ...paidFailed, status: 'completed', supplier_status: 'successful' }, 'live_manual').ready
);

const emptyList = interpretSupplierLookup({ httpStatus: 200, body: [], totalCount: null, externalId });
const documentedMiss = interpretSupplierLookup({
  httpStatus: 404,
  body: { errors: [{ code: DTONE_TRANSACTION_NOT_FOUND_CODE, message: 'Transaction not found' }] },
  totalCount: null,
  externalId,
});
const wrongNotFound = interpretSupplierLookup({
  httpStatus: 404,
  body: { errors: [{ code: 1000404, message: 'Resource not found' }] },
  totalCount: null,
  externalId,
});
const productNotFound = interpretSupplierLookup({
  httpStatus: 404,
  body: { errors: [{ code: 1003001, message: 'Product is not available in your account' }] },
  totalCount: null,
  externalId,
});
const bareNotFound = interpretSupplierLookup({ httpStatus: 404, body: null, totalCount: null, externalId });
const authFailure = interpretSupplierLookup({ httpStatus: 401, body: { errors: [{ code: 1000401, message: 'Unauthorized' }] }, totalCount: null, externalId });
const serverFailure = interpretSupplierLookup({ httpStatus: 500, body: null, totalCount: null, externalId });
const hiddenRows = interpretSupplierLookup({ httpStatus: 200, body: [], totalCount: 2, externalId });
const delivered = interpretSupplierLookup({ httpStatus: 200, body: [transaction('COMPLETED')], totalCount: 1, externalId });
const confirmed = interpretSupplierLookup({ httpStatus: 200, body: [transaction('CONFIRMED')], totalCount: 1, externalId });
const declined = interpretSupplierLookup({
  httpStatus: 200,
  body: [transaction('DECLINED', 'DECLINED-INVALID-CREDIT-PARTY')],
  totalCount: 1,
  externalId,
});
const reversed = interpretSupplierLookup({ httpStatus: 200, body: [transaction('REVERSED')], totalCount: 1, externalId });
const mismatched = interpretSupplierLookup({ httpStatus: 200, body: [transaction('DECLINED', 'DECLINED', 'bt_other')], totalCount: 1, externalId });
const duplicateRows = interpretSupplierLookup({
  httpStatus: 200,
  body: [transaction('DECLINED'), transaction('DECLINED')],
  totalCount: 2,
  externalId,
});
const unknown = interpretSupplierLookup({ httpStatus: 200, body: [transaction('HOLDING')], totalCount: 1, externalId });

check('empty list means the reference was not accepted', emptyList.kind === 'not_accepted' && supplierRetryDecision(emptyList).retry && supplierRetryDecision(emptyList).retry && (supplierRetryDecision(emptyList) as { reference?: string }).reference === 'keep');
check('documented 1008004 means the transaction was not found', documentedMiss.kind === 'not_accepted' && supplierRetryDecision(documentedMiss).retry);
check('a generic 404 is not proof the transaction is absent', wrongNotFound.kind === 'ambiguous' && !supplierRetryDecision(wrongNotFound).retry);
check('a product 404 is not proof the transaction is absent', productNotFound.kind === 'ambiguous' && !supplierRetryDecision(productNotFound).retry);
check('a 404 without error 1008004 stays ambiguous', bareNotFound.kind === 'ambiguous' && !supplierRetryDecision(bareNotFound).retry);
check('authentication and server lookup failures stay ambiguous', authFailure.kind === 'ambiguous' && serverFailure.kind === 'ambiguous' && !supplierRetryDecision(authFailure).retry && !supplierRetryDecision(serverFailure).retry);
check('a non-zero total with an empty page stays ambiguous', hiddenRows.kind === 'ambiguous' && !supplierRetryDecision(hiddenRows).retry);
check('a completed transaction cannot be resent', delivered.kind === 'transaction' && !supplierRetryDecision(delivered).retry && reconciliationUpdate(delivered).update && (reconciliationUpdate(delivered) as { orderStatus?: string }).orderStatus === 'completed');
check('a confirmed in-progress transaction cannot be resent', confirmed.kind === 'transaction' && !supplierRetryDecision(confirmed).retry && (reconciliationUpdate(confirmed) as { supplierStatus?: string }).supplierStatus === 'pending');
check('a declined transaction can be recovered with a new reference', declined.kind === 'transaction' && supplierRetryDecision(declined).retry && (supplierRetryDecision(declined) as { reference?: string }).reference === 'replace');
check('a reversed transaction stays blocked', reversed.kind === 'transaction' && !supplierRetryDecision(reversed).retry);
check('an unmatched list is not treated as nonexistent', mismatched.kind === 'ambiguous' && !supplierRetryDecision(mismatched).retry);
check('multiple matches stay blocked', duplicateRows.kind === 'ambiguous' && !supplierRetryDecision(duplicateRows).retry);
check('an unrecognized status does not authorize a retry', unknown.kind === 'transaction' && !supplierRetryDecision(unknown).retry && !reconciliationUpdate(unknown).update);
check('not-accepted evidence does not itself change the order', !reconciliationUpdate(emptyList).update && !reconciliationUpdate(authFailure).update);

const replacement = nextRejectedSupplierReference(orderId, externalId);
const secondReplacement = replacement ? nextRejectedSupplierReference(orderId, replacement) : null;
check('rejected recovery keeps the order identity in the next external id', replacement === `${externalId}r2` && secondReplacement === `${externalId}r3`);
check('a foreign supplier reference cannot be replaced', nextRejectedSupplierReference(orderId, 'bt_ffffffffffffffffffffffffffffffff') === null);
check('duplicate external id error is recognized without sending', hasDtOneErrorCode({ errors: [{ code: DTONE_EXTERNAL_ID_ALREADY_USED_CODE, message: 'Transaction external ID has already been used' }] }, DTONE_EXTERNAL_ID_ALREADY_USED_CODE) && dtOneErrorCodes({ errors: [] }).length === 0);

const fulfillmentSource = readFileSync(join(root, 'supabase/functions/fulfill-topup/index.ts'), 'utf8');
const recoveryMigration = readFileSync(join(root, 'supabase/migrations/20261210_000018_boulio_paid_fulfillment_recovery.sql'), 'utf8');
const originalClaim = readFileSync(join(root, 'supabase/migrations/20260708_000011_boulio_atomic_fulfillment.sql'), 'utf8');
check('fulfillment uses the lookup decision and the recovery claim', fulfillmentSource.includes('interpretSupplierLookup') && fulfillmentSource.includes('recover_topup_fulfillment') && !fulfillmentSource.includes('stripe.'));
const recoveryAssignments = [...recoveryMigration.matchAll(/update public\.topup_orders o\s+set([\s\S]*?)\n\s*where/gi)].map((match) => match[1]);
check(
  'recovery claim does not assign payment or Stripe fields',
  recoveryAssignments.length === 2 && recoveryAssignments.every((clause) => !clause.includes('payment_status') && !clause.includes('stripe_'))
);
check('first fulfillment claim still requires an unsent order', originalClaim.includes("o.supplier_status = 'not_sent'") && originalClaim.includes('o.supplier_reference is null'));

spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
const started = spawnSync(
  'docker',
  ['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=sandbox', '-e', 'POSTGRES_DB=postgres', 'postgres:17-alpine'],
  { encoding: 'utf8' }
);
check('recovery database started', started.status === 0);

function psql(sql: string) {
  return spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA'], {
    input: sql,
    encoding: 'utf8',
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
    check('recovery database accepted connections', ready);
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
      check('recovery auth bootstrap applies', bootstrap.status === 0);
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
          check(`migration ${file}`, false);
          break;
        }
      }
      check('migrations through paid fulfillment recovery apply', migrationsOk);
      if (migrationsOk) {
        const seeded = psql(`
          insert into auth.users (id) values ('${ownerId}');
          insert into public.topup_orders (
            id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
            amount_usd, service_fee_usd, total_usd, status, payment_status
          ) values
            ('${orderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test', 5.00, 0.99, 5.99, 'pending_payment', 'unpaid'),
            ('${rejectedOrderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test', 5.00, 0.99, 5.99, 'pending_payment', 'unpaid'),
            ('${unpaidOrderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test', 5.00, 0.99, 5.99, 'pending_payment', 'unpaid'),
            ('${reconcileOrderId}', '${ownerId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Test', 5.00, 0.99, 5.99, 'pending_payment', 'unpaid');
          update public.topup_orders set
            status = 'failed', payment_status = 'paid', supplier_status = 'failed',
            supplier_reference = '${externalId}', stripe_payment_intent_id = 'pi_recovery',
            paid_at = '2026-12-10T05:00:00Z'
          where id = '${orderId}';
          update public.topup_orders set
            status = 'failed', payment_status = 'paid', supplier_status = 'failed',
            supplier_reference = '${canonicalExternalId(rejectedOrderId)}', stripe_payment_intent_id = 'pi_rejected',
            paid_at = '2026-12-10T05:00:00Z'
          where id = '${rejectedOrderId}';
          update public.topup_orders set
            status = 'failed', payment_status = 'unpaid', supplier_status = 'failed',
            supplier_reference = '${canonicalExternalId(unpaidOrderId)}'
          where id = '${unpaidOrderId}';
          update public.topup_orders set
            status = 'failed', payment_status = 'paid', supplier_status = 'failed',
            supplier_reference = '${canonicalExternalId(reconcileOrderId)}', stripe_payment_intent_id = 'pi_reconcile',
            paid_at = '2026-12-10T05:00:00Z'
          where id = '${reconcileOrderId}';
        `);
        check('paid failed orders can be seeded', seeded.status === 0);

        const before = psql(`select payment_status || '|' || stripe_payment_intent_id || '|' || paid_at::text || '|' || supplier_reference from public.topup_orders where id = '${orderId}'`).stdout.trim();
        const sameReference = externalId;
        const firstRecovery = psql(`select count(*) from public.recover_topup_fulfillment('${orderId}'::uuid, '${sameReference}', '${sameReference}');`);
        const secondRecovery = psql(`select count(*) from public.recover_topup_fulfillment('${orderId}'::uuid, '${sameReference}', '${sameReference}');`);
        const afterSame = psql(`select payment_status || '|' || status || '|' || supplier_status || '|' || supplier_reference || '|' || stripe_payment_intent_id || '|' || paid_at::text from public.topup_orders where id = '${orderId}'`).stdout.trim();
        check('one recovery claim reuses the reference and a second does not send', firstRecovery.stdout.trim() === '1' && secondRecovery.stdout.trim() === '0');
        check('recovery does not create another Stripe charge', before.startsWith('paid|pi_recovery|') && afterSame.startsWith(`paid|processing|processing|${externalId}|pi_recovery|2026-12-10`));

        const parallel = await Promise.all([
          psqlAsync(`select count(*) from public.recover_topup_fulfillment('${rejectedOrderId}'::uuid, '${canonicalExternalId(rejectedOrderId)}', '${canonicalExternalId(rejectedOrderId)}r2');`),
          psqlAsync(`select count(*) from public.recover_topup_fulfillment('${rejectedOrderId}'::uuid, '${canonicalExternalId(rejectedOrderId)}', '${canonicalExternalId(rejectedOrderId)}r2');`),
        ]);
        const parallelCounts = parallel.map((result) => result.stdout.trim()).sort();
        const rejectedState = psql(`select payment_status || '|' || supplier_reference || '|' || stripe_payment_intent_id from public.topup_orders where id = '${rejectedOrderId}'`).stdout.trim();
        check('concurrent recovery claims create one supplier reference', parallelCounts.join(',') === '0,1' && rejectedState === `paid|${canonicalExternalId(rejectedOrderId)}r2|pi_rejected`);

        const unpaidRecovery = psql(`select count(*) from public.recover_topup_fulfillment('${unpaidOrderId}'::uuid, '${canonicalExternalId(unpaidOrderId)}', '${canonicalExternalId(unpaidOrderId)}');`);
        check('unpaid recovery claim changes nothing', unpaidRecovery.stdout.trim() === '0');
        const unpaidFinalize = psql(`select count(*) from public.finalize_topup_fulfillment('${unpaidOrderId}'::uuid, 'successful', 'completed', '${canonicalExternalId(unpaidOrderId)}');`);
        const directReconcile = psql(`select count(*) from public.finalize_topup_fulfillment('${reconcileOrderId}'::uuid, 'successful', 'completed', '${canonicalExternalId(reconcileOrderId)}');`);
        const directState = psql(`select status || '|' || supplier_status || '|' || supplier_reference || '|' || payment_status || '|' || stripe_payment_intent_id from public.topup_orders where id = '${reconcileOrderId}'`).stdout.trim();
        check('unpaid finalize does not mark the order completed', unpaidFinalize.stdout.trim() === '0' && psql(`select payment_status || '|' || status from public.topup_orders where id = '${unpaidOrderId}'`).stdout.trim() === 'unpaid|failed');
        check('failed paid reconciliation keeps the original payment and reference', directReconcile.stdout.trim() === '1' && directState === `completed|successful|${canonicalExternalId(reconcileOrderId)}|paid|pi_reconcile`);

        const reconciled = psql(`select count(*) from public.finalize_topup_fulfillment('${orderId}'::uuid, 'successful', 'completed', '${externalId}');`);
        const reconciledState = psql(`select status || '|' || supplier_status || '|' || supplier_reference || '|' || payment_status || '|' || stripe_payment_intent_id from public.topup_orders where id = '${orderId}'`).stdout.trim();
        const wrongReference = psql(`select count(*) from public.finalize_topup_fulfillment('${orderId}'::uuid, 'failed', 'failed', 'bt_other');`);
        check('reconciliation completes the same payment and reference', reconciled.stdout.trim() === '1' && reconciledState === `completed|successful|${externalId}|paid|pi_recovery`);
        check('reconciliation cannot replace the supplier reference', wrongReference.stdout.trim() === '0' && psql(`select supplier_reference from public.topup_orders where id = '${orderId}'`).stdout.trim() === externalId);

        const anon = psql(`set role anon; select public.recover_topup_fulfillment('${unpaidOrderId}'::uuid, 'x', 'y');`);
        check('anonymous role cannot recover fulfillment', anon.status !== 0);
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
console.log('fulfillment recovery checks passed');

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
