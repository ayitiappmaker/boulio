/**
 * Isolated Postgres integration tests for Phase 02H.6A refund ledger RPCs.
 * Requires Docker container boulio-sandbox-db (or BOULIO_REFUND_TEST_DB_* env).
 * Does not touch production or issue Stripe refunds.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function loadSandboxPassword() {
  const envPath = resolve(process.cwd(), 'deploy/self-hosted/.env.sandbox');
  if (!existsSync(envPath)) {
    return '';
  }
  const match = readFileSync(envPath, 'utf8').match(/^POSTGRES_PASSWORD=(.*)$/m);
  return match?.[1]?.trim() ?? '';
}

const CONTAINER = process.env.BOULIO_REFUND_TEST_DB_CONTAINER ?? 'boulio-sandbox-db';
const DB_NAME = process.env.BOULIO_REFUND_TEST_DB_NAME ?? 'boulio_refund_itest';
const PG_USER = process.env.BOULIO_REFUND_TEST_DB_USER ?? 'postgres';
const PG_PASSWORD =
  process.env.BOULIO_REFUND_TEST_DB_PASSWORD ??
  process.env.POSTGRES_PASSWORD ??
  loadSandboxPassword();

let failed = 0;

function check(name: string, ok: boolean, detail?: string) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
    return;
  }
  console.log(`PASS ${name}`);
}

function psql(sql: string, db = DB_NAME): string {
  const args = [
    'exec',
    '-e',
    `PGPASSWORD=${PG_PASSWORD}`,
    CONTAINER,
    'psql',
    '-U',
    PG_USER,
    '-d',
    db,
    '-v',
    'ON_ERROR_STOP=1',
    '-At',
    '-c',
    sql,
  ];
  return execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }).trim();
}

function psqlFile(path: string, db = DB_NAME) {
  const sql = readFileSync(path, 'utf8');
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      '-e',
      `PGPASSWORD=${PG_PASSWORD}`,
      CONTAINER,
      'psql',
      '-U',
      PG_USER,
      '-d',
      db,
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: sql, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }
  );
}

function jsonRpc(sql: string) {
  const raw = psql(sql);
  if (!raw) {
    return null;
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

function seedPaidOrder(input?: {
  totalUsd?: number;
  paymentStatus?: string;
  supplierStatus?: string;
  supplierReference?: string | null;
  paymentIntentId?: string;
}) {
  const userId = randomUUID();
  const orderId = randomUUID();
  const total = input?.totalUsd ?? 5.99;
  const amount = Number((total - 0.49).toFixed(2));
  const pi = input?.paymentIntentId ?? `pi_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const paymentStatus = input?.paymentStatus ?? 'paid';
  const supplierStatus = input?.supplierStatus ?? 'failed';
  const supplierReference = input?.supplierReference === undefined ? 'ext-seed' : input.supplierReference;

  psql(`insert into auth.users (id) values ('${userId}')`);
  psql(`
    insert into public.topup_orders (
      id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
      amount_usd, service_fee_usd, total_usd, status, payment_status, supplier_status,
      supplier_reference, stripe_payment_intent_id, paid_at, payment_provider
    ) values (
      '${orderId}', '${userId}', 'Digicel', 'airtime', 'Digicel $5', '+50937123456', 'Test',
      ${amount}, 0.49, ${total},
      '${paymentStatus === 'paid' || paymentStatus === 'refunded' ? 'paid' : 'pending_payment'}',
      '${paymentStatus}', '${supplierStatus}',
      ${supplierReference == null ? 'null' : `'${supplierReference}'`},
      '${pi}', now(), 'stripe'
    )
  `);

  return { userId, orderId, paymentIntentId: pi, totalUsd: total };
}

function applyRefund(input: {
  orderId: string;
  eventId: string;
  refundId: string;
  paymentIntentId: string;
  amountUsd: number;
  source?: string;
  actor?: string | null;
}) {
  const source = input.source ?? 'stripe_webhook';
  const actor = input.actor == null ? 'null' : `'${input.actor.replace(/'/g, "''")}'`;
  return jsonRpc(`
    select public.apply_topup_stripe_refund(
      '${input.orderId}'::uuid,
      '${input.eventId}',
      '${input.refundId}',
      '${input.paymentIntentId}',
      ${input.amountUsd},
      'usd',
      1700000000,
      '${source}',
      ${actor}
    )::text
  `);
}

function orderState(orderId: string) {
  const row = psql(`
    select payment_status || '|' || refunded_amount_usd::text || '|' || coalesce(refund_conflict, '')
    from public.topup_orders where id = '${orderId}'
  `);
  const [paymentStatus, refundedAmountUsd, refundConflict] = row.split('|');
  return {
    paymentStatus,
    refundedAmountUsd: Number(refundedAmountUsd),
    refundConflict: refundConflict || null,
  };
}

function setupDatabase() {
  if (!PG_PASSWORD) {
    throw new Error('POSTGRES_PASSWORD / BOULIO_REFUND_TEST_DB_PASSWORD required');
  }

  psql(`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${DB_NAME}' and pid <> pg_backend_pid()`, 'postgres');
  psql(`drop database if exists ${DB_NAME}`, 'postgres');
  psql(`create database ${DB_NAME}`, 'postgres');

  const root = resolve(process.cwd());
  psqlFile(resolve(root, 'supabase/tests/standalone_postgres_bootstrap.sql'));
  psqlFile(resolve(root, 'supabase/tests/refund_reconciliation_fixture.sql'));
  psqlFile(resolve(root, 'supabase/migrations/20261212_000022_boulio_stripe_refund_reconciliation.sql'));
}

function runTests() {
  setupDatabase();

  // 1) Cumulative snapshot (expanded entries) then already-included individual refund.
  {
    const order = seedPaidOrder();
    const first = applyRefund({
      orderId: order.orderId,
      eventId: 'evt_charge_1:refund:re_included',
      refundId: 're_included',
      paymentIntentId: order.paymentIntentId,
      amountUsd: 5.99,
    });
    const second = applyRefund({
      orderId: order.orderId,
      eventId: 'evt_refund_included',
      refundId: 're_included',
      paymentIntentId: order.paymentIntentId,
      amountUsd: 5.99,
    });
    const state = orderState(order.orderId);
    check(
      'DB: charge expansion then included individual refund is idempotent',
      first?.result === 'applied' &&
        second?.result === 'idempotent_replay' &&
        state.refundedAmountUsd === 5.99 &&
        state.paymentStatus === 'refunded'
    );
  }

  // 2) Individual refund then cumulative snapshot for the same refund ID.
  {
    const order = seedPaidOrder();
    const first = applyRefund({
      orderId: order.orderId,
      eventId: 'evt_refund_first',
      refundId: 're_then_charge',
      paymentIntentId: order.paymentIntentId,
      amountUsd: 5.99,
    });
    const second = applyRefund({
      orderId: order.orderId,
      eventId: 'evt_charge_2:refund:re_then_charge',
      refundId: 're_then_charge',
      paymentIntentId: order.paymentIntentId,
      amountUsd: 5.99,
    });
    const state = orderState(order.orderId);
    check(
      'DB: individual refund then charge snapshot is idempotent',
      first?.result === 'applied' &&
        second?.result === 'idempotent_replay' &&
        state.refundedAmountUsd === 5.99
    );
  }

  // 3) Concurrent distinct partial refunds accumulate.
  {
    const order = seedPaidOrder();
    const sql = `
      select
        (select result from public.apply_topup_stripe_refund(
          '${order.orderId}'::uuid, 'evt_c_a', 're_c_a', '${order.paymentIntentId}', 2.00, 'usd', 1, 'stripe_webhook', null
        )) as a,
        (select result from public.apply_topup_stripe_refund(
          '${order.orderId}'::uuid, 'evt_c_b', 're_c_b', '${order.paymentIntentId}', 3.99, 'usd', 2, 'stripe_webhook', null
        )) as b;
    `;
    // True concurrency via dblink-less parallel sessions using two backends.
    const sessionA = `
      begin;
      select public.apply_topup_stripe_refund(
        '${order.orderId}'::uuid, 'evt_par_a', 're_par_a', '${order.paymentIntentId}', 2.00, 'usd', 1, 'stripe_webhook', null
      )::text;
    `;
    // Use pg_advisory + two connections through a DO block that opens parallel workers via dblink if available;
    // fallback: sequential under explicit lock still validates ledger sum; then a second race via bash.
    void sessionA;
    void sql;

    const raceScript = `
set -e
export PGPASSWORD='${PG_PASSWORD.replace(/'/g, `'\\''`)}'
A=$(docker exec -e PGPASSWORD boulio-sandbox-db psql -U ${PG_USER} -d ${DB_NAME} -At -c "select public.apply_topup_stripe_refund('${order.orderId}'::uuid, 'evt_par_a', 're_par_a', '${order.paymentIntentId}', 2.00, 'usd', 1, 'stripe_webhook', null)::text" &)
B=$(docker exec -e PGPASSWORD boulio-sandbox-db psql -U ${PG_USER} -d ${DB_NAME} -At -c "select public.apply_topup_stripe_refund('${order.orderId}'::uuid, 'evt_par_b', 're_par_b', '${order.paymentIntentId}', 3.99, 'usd', 2, 'stripe_webhook', null)::text" &)
wait
`;
    execFileSync('bash', ['-lc', raceScript], { encoding: 'utf8' });
    const state = orderState(order.orderId);
    const count = Number(psql(`select count(*) from public.topup_payment_refunds where order_id = '${order.orderId}'`));
    check(
      'DB: concurrent distinct partial refunds accumulate',
      count === 2 && state.refundedAmountUsd === 5.99 && state.paymentStatus === 'refunded'
    );
  }

  // 4) Concurrent duplicate refund events never double-count.
  {
    const order = seedPaidOrder();
    const raceScript = `
set -e
export PGPASSWORD='${PG_PASSWORD.replace(/'/g, `'\\''`)}'
docker exec -e PGPASSWORD boulio-sandbox-db psql -U ${PG_USER} -d ${DB_NAME} -At -c "select public.apply_topup_stripe_refund('${order.orderId}'::uuid, 'evt_dup_same', 're_dup_same', '${order.paymentIntentId}', 5.99, 'usd', 1, 'stripe_webhook', null)::text" &
docker exec -e PGPASSWORD boulio-sandbox-db psql -U ${PG_USER} -d ${DB_NAME} -At -c "select public.apply_topup_stripe_refund('${order.orderId}'::uuid, 'evt_dup_same', 're_dup_same', '${order.paymentIntentId}', 5.99, 'usd', 1, 'stripe_webhook', null)::text" &
wait
`;
    execFileSync('bash', ['-lc', raceScript], { encoding: 'utf8' });
    const state = orderState(order.orderId);
    const count = Number(psql(`select count(*) from public.topup_payment_refunds where order_id = '${order.orderId}'`));
    check(
      'DB: concurrent duplicate refund events do not double-count',
      count === 1 && state.refundedAmountUsd === 5.99 && state.paymentStatus === 'refunded'
    );
  }

  // 5) Multiple manual partial refunds accumulate with operator audit.
  {
    const order = seedPaidOrder();
    const first = jsonRpc(`
      select public.reconcile_existing_topup_refund(
        '${order.orderId}'::uuid, '${order.paymentIntentId}', 're_manual_1', 2.00, 'usd', 'operator@boulio.test'
      )::text
    `);
    const second = jsonRpc(`
      select public.reconcile_existing_topup_refund(
        '${order.orderId}'::uuid, '${order.paymentIntentId}', 're_manual_2', 3.99, 'usd', 'operator@boulio.test'
      )::text
    `);
    const actors = psql(`
      select string_agg(actor, ',' order by created_at)
      from public.topup_payment_refunds where order_id = '${order.orderId}'
    `);
    const state = orderState(order.orderId);
    check(
      'DB: multiple manual partial refunds accumulate with actor audit',
      first?.result === 'applied' &&
        second?.result === 'applied' &&
        state.refundedAmountUsd === 5.99 &&
        actors === 'operator@boulio.test,operator@boulio.test'
    );
  }

  // 6) Refund before payment confirmation is atomically queued, then drained on confirm.
  {
    const userId = randomUUID();
    const orderId = randomUUID();
    const pi = `pi_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    psql(`insert into auth.users (id) values ('${userId}')`);
    psql(`
      insert into public.topup_orders (
        id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status, supplier_status,
        stripe_payment_intent_id
      ) values (
        '${orderId}', '${userId}', 'Digicel', 'airtime', 'Digicel $5', '+50937123456', 'Test',
        5.50, 0.49, 5.99, 'pending_payment', 'unpaid', 'not_sent', '${pi}'
      )
    `);

    const queued = jsonRpc(`
      select public.apply_or_queue_topup_stripe_refund(
        '${orderId}'::uuid, 'evt_early', 're_early', '${pi}', 5.99, 'usd', 1700000000
      )::text
    `);
    const confirmed = jsonRpc(`
      select public.confirm_topup_payment(
        '${orderId}'::uuid, '${userId}'::uuid, null, '${pi}', 599, 'usd'
      )::text
    `);
    const state = orderState(orderId);
    const pendingLeft = Number(psql(`select count(*) from public.topup_pending_stripe_refunds where stripe_payment_intent_id = '${pi}'`));
    const claimed = Number(psql(`select count(*) from public.claim_topup_fulfillment('${orderId}'::uuid, 'ext-early')`));
    check(
      'DB: refund before payment is queued and drained on confirm',
      queued?.result === 'queued' &&
        confirmed?.result === 'paid' &&
        state.paymentStatus === 'refunded' &&
        state.refundedAmountUsd === 5.99 &&
        pendingLeft === 0 &&
        claimed === 0
    );
  }

  // 6b) Concurrent apply-or-queue vs confirm cannot strand a refund or leave fulfillable paid state.
  {
    const userId = randomUUID();
    const orderId = randomUUID();
    const pi = `pi_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    psql(`insert into auth.users (id) values ('${userId}')`);
    psql(`
      insert into public.topup_orders (
        id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status, supplier_status,
        stripe_payment_intent_id, supplier_reference
      ) values (
        '${orderId}', '${userId}', 'Digicel', 'airtime', 'Digicel $5', '+50937123456', 'Test',
        5.50, 0.49, 5.99, 'pending_payment', 'unpaid', 'not_sent', '${pi}', null
      )
    `);

    let raceOk = true;
    for (let i = 0; i < 12; i += 1) {
      // Reset order + clear ledger/pending for each race iteration.
      psql(`delete from public.topup_payment_refunds where order_id = '${orderId}'`);
      psql(`delete from public.topup_pending_stripe_refunds where stripe_payment_intent_id = '${pi}'`);
      psql(`
        update public.topup_orders
        set payment_status = 'unpaid', status = 'pending_payment', paid_at = null,
            refunded_amount_usd = 0, refund_conflict = null, supplier_status = 'not_sent',
            supplier_reference = null, payment_provider = null
        where id = '${orderId}'
      `);

      const refundId = `re_race_${i}`;
      const eventId = `evt_race_${i}`;
      const raceScript = `
set -e
export PGPASSWORD='${PG_PASSWORD.replace(/'/g, `'\\''`)}'
docker exec -e PGPASSWORD ${CONTAINER} psql -U ${PG_USER} -d ${DB_NAME} -At -c "select public.apply_or_queue_topup_stripe_refund('${orderId}'::uuid, '${eventId}', '${refundId}', '${pi}', 5.99, 'usd', ${1700000000 + i})::text" &
docker exec -e PGPASSWORD ${CONTAINER} psql -U ${PG_USER} -d ${DB_NAME} -At -c "select public.confirm_topup_payment('${orderId}'::uuid, '${userId}'::uuid, null, '${pi}', 599, 'usd')::text" &
wait
`;
      execFileSync('bash', ['-lc', raceScript], { encoding: 'utf8' });

      const state = orderState(orderId);
      const pendingLeft = Number(
        psql(`select count(*) from public.topup_pending_stripe_refunds where stripe_payment_intent_id = '${pi}'`)
      );
      const ledgerCount = Number(
        psql(`select count(*) from public.topup_payment_refunds where order_id = '${orderId}'`)
      );
      const claimed = Number(
        psql(`select count(*) from public.claim_topup_fulfillment('${orderId}'::uuid, 'ext-race-${i}')`)
      );

      if (
        !(
          state.paymentStatus === 'refunded' &&
          state.refundedAmountUsd === 5.99 &&
          pendingLeft === 0 &&
          ledgerCount === 1 &&
          claimed === 0
        )
      ) {
        raceOk = false;
        console.error(
          `race iteration ${i} state=${JSON.stringify(state)} pending=${pendingLeft} ledger=${ledgerCount} claimed=${claimed}`
        );
        break;
      }
    }
    check(
      'DB: concurrent apply-or-queue vs confirm never strands refund or leaves fulfillable paid order',
      raceOk
    );
  }

  // 7) Simulated DB failure then successful retry (unique event still applies once).
  {
    const order = seedPaidOrder();
    // First attempt intentionally uses invalid currency to simulate rejected persistence.
    const failedAttempt = jsonRpc(`
      select public.apply_topup_stripe_refund(
        '${order.orderId}'::uuid, 'evt_retry', 're_retry', '${order.paymentIntentId}', 5.99, 'htg', 1, 'stripe_webhook', null
      )::text
    `);
    const retry = applyRefund({
      orderId: order.orderId,
      eventId: 'evt_retry',
      refundId: 're_retry',
      paymentIntentId: order.paymentIntentId,
      amountUsd: 5.99,
    });
    const state = orderState(order.orderId);
    check(
      'DB: failed attempt then successful webhook retry applies once',
      failedAttempt?.result === 'currency_mismatch' &&
        retry?.result === 'applied' &&
        state.refundedAmountUsd === 5.99
    );
  }

  // 8) Delayed payment-success after refund cannot overwrite refund state / claim fulfillment.
  {
    const order = seedPaidOrder({ supplierStatus: 'not_sent', supplierReference: null });
    applyRefund({
      orderId: order.orderId,
      eventId: 'evt_already',
      refundId: 're_already',
      paymentIntentId: order.paymentIntentId,
      amountUsd: 5.99,
    });
    const userId = psql(`select user_id::text from public.topup_orders where id = '${order.orderId}'`);
    const delayed = jsonRpc(`
      select public.confirm_topup_payment(
        '${order.orderId}'::uuid,
        '${userId}'::uuid,
        null,
        '${order.paymentIntentId}',
        599,
        'usd'
      )::text
    `);
    const claimed = psql(`
      select count(*) from public.claim_topup_fulfillment('${order.orderId}'::uuid, 'ext-new')
    `);
    const state = orderState(order.orderId);
    check(
      'DB: delayed payment-success after refund does not overwrite or fulfill',
      delayed?.result === 'already_processed' &&
        Number(delayed?.refunded_amount_usd) === 5.99 &&
        delayed?.payment_status === 'refunded' &&
        Number(claimed) === 0 &&
        state.paymentStatus === 'refunded'
    );
  }

  // 9) Refunded order cannot initiate new supplier fulfillment; check_status path remains available in app layer.
  {
    const order = seedPaidOrder({ supplierStatus: 'failed', supplierReference: 'ext-old' });
    applyRefund({
      orderId: order.orderId,
      eventId: 'evt_block',
      refundId: 're_block',
      paymentIntentId: order.paymentIntentId,
      amountUsd: 5.99,
    });
    const claimed = Number(
      psql(`select count(*) from public.claim_topup_fulfillment('${order.orderId}'::uuid, 'ext-new')`)
    );
    const recovered = Number(
      psql(`
        select count(*) from public.recover_topup_fulfillment(
          '${order.orderId}'::uuid, 'ext-old', 'ext-newer'
        )
      `)
    );
    check('DB: refunded order cannot claim or recover fulfillment', claimed === 0 && recovered === 0);
  }

  // Manual reconcile rejects missing actor / mismatched PI.
  {
    const order = seedPaidOrder();
    const unauthorized = jsonRpc(`
      select public.reconcile_existing_topup_refund(
        '${order.orderId}'::uuid, '${order.paymentIntentId}', 're_unauth', 5.99, 'usd', null
      )::text
    `);
    const mismatch = jsonRpc(`
      select public.reconcile_existing_topup_refund(
        '${order.orderId}'::uuid, 'pi_wrong', 're_mismatch', 5.99, 'usd', 'operator@boulio.test'
      )::text
    `);
    check(
      'DB: manual reconcile requires actor and matching payment intent',
      unauthorized?.result === 'unauthorized' && mismatch?.result === 'payment_intent_mismatch'
    );
  }
}

try {
  runTests();
} catch (error) {
  failed += 1;
  console.error('FAIL DB integration harness', error);
}

if (failed > 0) {
  console.error(`${failed} refund DB integration checks failed`);
  process.exit(1);
}

console.log('refund DB integration checks passed');
