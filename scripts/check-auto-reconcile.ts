import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AUTO_FULFILLMENT_STALE_SECONDS } from '../supabase/functions/_shared/autoFulfillment.ts';
import {
  AUTO_RECONCILE_STALE_CLAIM_SECONDS,
  AUTO_RECONCILE_TICK_MS,
  AUTO_RECONCILE_WINDOW_MS,
  accumulateReconcilePage,
  buildDueBetaReconcileOrderQuery,
  createReconcileScheduler,
  executeReconcileAttempt,
  isAutoReconcileBetaOrderAuthorized,
  isAutoReconcileEnabled,
  isDeliveryConfirmedFromOrder,
  parseAutoReconcileBetaOrderIds,
  reconcileDueDecision,
  reconcileEligibility,
  reconcileOutcomeFromLookup,
  runReconcileTick,
  scanReconcileOrders,
  selectDueReconcileOrder,
  type ReconcileAuditRecord,
  type ReconcileCandidate,
  type ReconcileCheckResult,
} from '../supabase/functions/_shared/autoReconcile.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const now = Date.parse('2026-12-10T18:00:00.000Z');
const orderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const thirdId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const reference = 'bt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const otherReference = 'bt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const replacedReference = 'bt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaar2';

let failed = 0;

function check(name: string, condition: boolean) {
  if (!condition) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

function candidate(id: string, supplierReference: string, createdAt: string): ReconcileCandidate {
  return {
    id,
    payment_status: 'paid',
    status: 'processing',
    supplier_status: 'pending',
    supplier_reference: supplierReference,
    created_at: createdAt,
  };
}

function audit(targetId: string, supplierReference: string, createdAt: string, responseCode = 'SUPPLIER_PENDING'): ReconcileAuditRecord {
  return {
    target_id: targetId,
    supplier_reference: supplierReference,
    created_at: createdAt,
    response_code: responseCode,
  };
}

function iso(offsetMs: number) {
  return new Date(now + offsetMs).toISOString();
}

const eligible = candidate(orderId, reference, iso(-60 * 60 * 1000));

check(
  'reconciliation is disabled unless the value is exactly enabled',
  !isAutoReconcileEnabled(undefined) &&
    !isAutoReconcileEnabled('') &&
    !isAutoReconcileEnabled('disabled') &&
    !isAutoReconcileEnabled('true') &&
    !isAutoReconcileEnabled('Enabled') &&
    isAutoReconcileEnabled('enabled'),
);

check('a paid processing pending order with a reference is eligible', reconcileEligibility(eligible).eligible);
check('an unpaid order is ineligible', !reconcileEligibility({ ...eligible, payment_status: 'unpaid' }).eligible);
check('a paid unsent order is ineligible', !reconcileEligibility({ ...eligible, status: 'paid', supplier_status: 'not_sent', supplier_reference: null }).eligible);
check(
  'an in-flight processing claim is ineligible before the stale threshold',
  !reconcileEligibility(
    { ...eligible, supplier_status: 'processing', updated_at: iso(-60_000) },
    { now },
  ).eligible,
);
check(
  'a stale processing claim with a supplier reference becomes read-only eligible',
  reconcileEligibility(
    {
      ...eligible,
      supplier_status: 'processing',
      updated_at: iso(-(AUTO_RECONCILE_STALE_CLAIM_SECONDS * 1000 + 1)),
    },
    { now },
  ).eligible,
);
check(
  'stale processing eligibility reuses the fulfillment claim threshold',
  AUTO_RECONCILE_STALE_CLAIM_SECONDS === AUTO_FULFILLMENT_STALE_SECONDS &&
    AUTO_RECONCILE_STALE_CLAIM_SECONDS === 300,
);
check('a failed supplier order is ineligible', !reconcileEligibility({ ...eligible, status: 'failed', supplier_status: 'failed' }).eligible);
check('a completed order is ineligible', !reconcileEligibility({ ...eligible, status: 'completed', supplier_status: 'successful' }).eligible);
check('an empty supplier reference is ineligible', !reconcileEligibility({ ...eligible, supplier_reference: '   ' }).eligible);
check(
  'a fully refunded order with a pending supplier reference stays read-only eligible',
  reconcileEligibility({ ...eligible, payment_status: 'refunded', refunded_amount_usd: 5.99 }).eligible,
);
check(
  'a partially refunded paid order with a pending supplier reference stays read-only eligible',
  reconcileEligibility({ ...eligible, payment_status: 'paid', refunded_amount_usd: 1 }).eligible,
);
check(
  'delivery is confirmed only from verified order and supplier statuses',
  !isDeliveryConfirmedFromOrder({ status: 'processing', supplier_status: 'pending' }) &&
    !isDeliveryConfirmedFromOrder({ status: 'completed', supplier_status: 'pending' }) &&
    isDeliveryConfirmedFromOrder({ status: 'completed', supplier_status: 'successful' }),
);

check(
  'reconciliation beta allowlist authorizes only listed orders',
  parseAutoReconcileBetaOrderIds('').size === 0 &&
    !isAutoReconcileBetaOrderAuthorized(orderId, '') &&
    !isAutoReconcileBetaOrderAuthorized(orderId, otherId) &&
    isAutoReconcileBetaOrderAuthorized(orderId, `${orderId},${otherId}`),
);

const betaQuery = buildDueBetaReconcileOrderQuery({ betaAllowlist: orderId, limit: 50, now });
const staleCutoff = new Date(now - AUTO_RECONCILE_STALE_CLAIM_SECONDS * 1000).toISOString();
check(
  'beta reconcile query filters by allowlist before limit and includes stale processing claims',
  betaQuery.ok &&
    betaQuery.path.includes(`id=in.(${orderId})`) &&
    betaQuery.path.includes('or=(payment_status.eq.paid,payment_status.eq.refunded)') &&
    betaQuery.path.includes('supplier_status.eq.pending') &&
    betaQuery.path.includes('supplier_status.eq.processing') &&
    betaQuery.path.includes(`updated_at.lt.${encodeURIComponent(staleCutoff)}`) &&
    betaQuery.path.includes('updated_at') &&
    betaQuery.path.includes('limit=50'),
);
check('empty reconcile beta allowlist yields no due-order query', buildDueBetaReconcileOrderQuery({ betaAllowlist: '' }).ok === false);

const staleProcessingOrder = {
  ...eligible,
  supplier_status: 'processing' as const,
  updated_at: iso(-(AUTO_RECONCILE_STALE_CLAIM_SECONDS * 1000 + 1)),
};
check(
  'a stale processing claim is due for automatic status reconciliation',
  reconcileDueDecision({ now, order: staleProcessingOrder, audits: [] }).due,
);
check(
  'an active processing claim is not due for automatic status reconciliation',
  !reconcileDueDecision({
    now,
    order: { ...eligible, supplier_status: 'processing', updated_at: iso(-1_000) },
    audits: [],
  }).due,
);

const refundedPending = await attempt({
  order: { ...eligible, payment_status: 'refunded', refunded_amount_usd: 5.99 },
  checkStatus: async () => checked('delivered', { paymentStatus: 'refunded' }),
});
check(
  'refunded pending reference can be reconciled without changing payment status',
  refundedPending.result.lookupCalled &&
    refundedPending.result.code === 'SUPPLIER_DELIVERED' &&
    refundedPending.result.paymentStatus === 'refunded' &&
    refundedPending.result.supplierReference === reference,
);

check('the first pending reference is due immediately', reconcileDueDecision({ now, order: eligible, audits: [] }).due);
const backoffSteps = [
  [1, 30_000],
  [2, 60_000],
  [3, 120_000],
  [4, 300_000],
  [5, 900_000],
  [7, 900_000],
] as const;
for (const [attempts, wait] of backoffSteps) {
  const rows = Array.from({ length: attempts }, (_, index) => audit(orderId, reference, iso(-wait - (attempts - index) * 1000)));
  const early = reconcileDueDecision({ now: now - 1, order: eligible, audits: rows.map((row, index) => index === rows.length - 1 ? { ...row, created_at: iso(-wait + 1) } : row) });
  const ready = reconcileDueDecision({ now, order: eligible, audits: rows.map((row, index) => index === rows.length - 1 ? { ...row, created_at: iso(-wait) } : row) });
  check(`${attempts} recorded attempts wait ${wait}ms`, !early.due && early.reason === 'not_due' && ready.due && ready.attempts === attempts);
}

const eight = Array.from({ length: 8 }, (_, index) => audit(orderId, reference, iso(-AUTO_RECONCILE_WINDOW_MS + (index + 1) * 60_000)));
const capped = reconcileDueDecision({ now, order: eligible, audits: eight });
check('eight attempts stop another lookup', !capped.due && capped.reason === 'attempt_cap' && capped.attempts === 8);

const windowAudits = [audit(orderId, reference, iso(-AUTO_RECONCILE_WINDOW_MS))];
const expired = reconcileDueDecision({ now, order: eligible, audits: windowAudits });
check('a two-hour polling window stops from the first stored attempt', !expired.due && expired.reason === 'window_elapsed');
const restarted = reconcileDueDecision({ now, order: eligible, audits: windowAudits });
check('a restart keeps the stored attempt count and deadline', !restarted.due && restarted.attempts === expired.attempts && restarted.reason === expired.reason);

const replaced = reconcileDueDecision({
  now,
  order: { ...eligible, supplier_reference: replacedReference },
  audits: eight,
});
check('attempt history follows the current supplier reference', replaced.due && replaced.attempts === 0 && replaced.supplierReference === replacedReference);

const unaccepted = reconcileDueDecision({
  now,
  order: eligible,
  audits: [audit(orderId, reference, iso(-60_000), 'SUPPLIER_REQUEST_NOT_ACCEPTED')],
});
check('an unaccepted reference stops polling', !unaccepted.due && unaccepted.reason === 'stopped');

check(
  'supplier outcomes reuse the existing status map',
  reconcileOutcomeFromLookup({ kind: 'transaction', disposition: 'delivered', externalId: reference, transactionId: '1', statusSummary: 'COMPLETED' }) === 'delivered' &&
    reconcileOutcomeFromLookup({ kind: 'transaction', disposition: 'rejected', externalId: reference, transactionId: '1', statusSummary: 'REJECTED' }) === 'rejected' &&
    reconcileOutcomeFromLookup({ kind: 'transaction', disposition: 'reversed', externalId: reference, transactionId: '1', statusSummary: 'REVERSED' }) === 'rejected' &&
    reconcileOutcomeFromLookup({ kind: 'transaction', disposition: 'in_progress', externalId: reference, transactionId: '1', statusSummary: 'SUBMITTED' }) === 'pending' &&
    reconcileOutcomeFromLookup({ kind: 'transaction', disposition: 'unknown', externalId: reference, transactionId: null, statusSummary: 'UNKNOWN' }) === 'no_finalize' &&
    reconcileOutcomeFromLookup({ kind: 'not_accepted', reason: 'transaction_not_found' }) === 'not_accepted' &&
    reconcileOutcomeFromLookup({ kind: 'ambiguous', reason: 'lookup_http_500' }) === 'ambiguous',
);

function checked(outcome: ReconcileCheckResult['outcome'], overrides: Partial<ReconcileCheckResult> = {}): ReconcileCheckResult {
  return {
    lookupPerformed: true,
    outcome,
    paymentStatus: 'paid',
    orderStatus: outcome === 'delivered' ? 'completed' : outcome === 'rejected' ? 'failed' : 'processing',
    supplierStatus: outcome === 'delivered' ? 'successful' : outcome === 'rejected' ? 'failed' : 'pending',
    supplierReference: reference,
    ...overrides,
  };
}

async function attempt(input: {
  order?: ReconcileCandidate;
  audits?: ReconcileAuditRecord[];
  reconfirm?: () => Promise<ReconcileCandidate | null>;
  begin?: () => Promise<{ ok: true; id: string } | { ok: false }>;
  finish?: () => Promise<{ ok: boolean }>;
  checkStatus?: () => Promise<ReconcileCheckResult>;
}) {
  let lookups = 0;
  const result = await executeReconcileAttempt({
    now,
    order: input.order ?? eligible,
    audits: input.audits ?? [],
    reconfirm: input.reconfirm ?? (async () => input.order ?? eligible),
    beginAttempt: input.begin ?? (async () => ({ ok: true, id: 'audit-1' })),
    finishAttempt: input.finish ?? (async () => ({ ok: true })),
    checkStatus: input.checkStatus ?? (async () => {
      lookups += 1;
      return checked('pending');
    }),
  });
  return { result, lookups };
}

const delivered = await attempt({
  checkStatus: async () => checked('delivered'),
});
check(
  'a delivered lookup completes without changing payment or reference',
  delivered.result.lookupCalled &&
    delivered.result.code === 'SUPPLIER_DELIVERED' &&
    delivered.result.paymentStatus === 'paid' &&
    delivered.result.supplierReference === reference,
);

const staleProcessing = await attempt({
  order: staleProcessingOrder,
  checkStatus: async () => checked('pending', { orderStatus: 'processing', supplierStatus: 'pending' }),
});
check(
  'a stale processing claim is reconciled without creating a new supplier reference',
  staleProcessing.result.lookupCalled &&
    staleProcessing.result.code === 'SUPPLIER_PENDING' &&
    staleProcessing.result.supplierReference === reference &&
    staleProcessing.result.paymentStatus === 'paid',
);
const activeProcessing = await attempt({
  order: { ...eligible, supplier_status: 'processing', updated_at: iso(-1_000) },
});
check(
  'an active processing claim does not call the supplier',
  !activeProcessing.result.lookupCalled &&
    activeProcessing.lookups === 0 &&
    activeProcessing.result.code === 'ineligible',
);

const rejected = await attempt({ checkStatus: async () => checked('rejected') });
check('a terminal supplier rejection is recorded and leaves payment paid', rejected.result.lookupCalled && rejected.result.code === 'SUPPLIER_REJECTED' && rejected.result.paymentStatus === 'paid');

const pending = await attempt({ checkStatus: async () => checked('pending') });
check('an in-progress supplier response stays pending', pending.result.code === 'SUPPLIER_PENDING' && pending.result.paymentStatus === 'paid' && pending.result.supplierReference === reference);

const ambiguous = await attempt({ checkStatus: async () => checked('ambiguous', { orderStatus: 'processing', supplierStatus: 'pending' }) });
check('an ambiguous response does not finalize the order', ambiguous.result.lookupCalled && ambiguous.result.code === 'SUPPLIER_STATUS_AMBIGUOUS' && ambiguous.result.paymentStatus === 'paid');

const timedOut = await attempt({
  checkStatus: async () => {
    throw new Error('DT One request timed out after 20 seconds.');
  },
});
check('a lookup timeout does not finalize the order', timedOut.lookups === 0 && timedOut.result.lookupCalled && timedOut.result.code === 'DTONE_TIMEOUT' && timedOut.result.paymentStatus === 'paid');

const missed = await attempt({ begin: async () => ({ ok: false }) });
check('a failed audit insert does not call the supplier', missed.lookups === 0 && missed.result.code === 'AUDIT_INSERT_FAILED' && !missed.result.lookupCalled);

const startedAt = iso(-1000);
const unfinished = await attempt({
  audits: [audit(orderId, reference, startedAt, 'reconcile_started')],
  checkStatus: async () => checked('pending'),
});
check('a recent stored attempt is not repeated after a restart', !unfinished.result.lookupCalled && unfinished.lookups === 0 && unfinished.result.code === 'not_due');

let finishCalls = 0;
const updateFailed = await attempt({
  finish: async () => {
    finishCalls += 1;
    return { ok: false };
  },
  checkStatus: async () => checked('pending'),
});
check('one lookup is not repeated when the audit update fails', updateFailed.result.lookupCalled && finishCalls === 1 && updateFailed.result.code === 'AUDIT_UPDATE_FAILED');

const changed = await attempt({
  reconfirm: async () => ({ ...eligible, supplier_reference: replacedReference }),
});
check('a changed reference is not reconciled', changed.lookups === 0 && changed.result.code === 'ELIGIBILITY_CHANGED' && changed.result.paymentStatus === 'paid');

const mismatch = await attempt({
  checkStatus: async () => checked('finalize_rejected', { orderStatus: 'processing', supplierStatus: 'pending', supplierReference: reference }),
});
check('a reference mismatch does not report a new reference or payment', mismatch.result.lookupCalled && mismatch.result.code === 'FINALIZE_NOT_APPLIED' && mismatch.result.paymentStatus === 'paid' && mismatch.result.supplierReference === reference);

const notAccepted = await attempt({ checkStatus: async () => checked('not_accepted', { orderStatus: 'processing', supplierStatus: 'pending' }) });
const stoppedAgain = await executeReconcileAttempt({
  now,
  order: eligible,
  audits: [audit(orderId, reference, iso(-1000), 'SUPPLIER_REQUEST_NOT_ACCEPTED')],
  reconfirm: async () => eligible,
  beginAttempt: async () => ({ ok: true, id: 'audit-2' }),
  finishAttempt: async () => ({ ok: true }),
  checkStatus: async () => checked('pending'),
});
check('an unaccepted lookup is not polled again', notAccepted.result.code === 'SUPPLIER_REQUEST_NOT_ACCEPTED' && !stoppedAgain.lookupCalled);

const older = candidate(orderId, reference, iso(-2 * 60 * 60 * 1000));
const newer = candidate(otherId, otherReference, iso(-30 * 60 * 1000));
const busy = candidate(thirdId, 'bt_cccccccccccccccccccccccccccccccc', iso(-3 * 60 * 60 * 1000));
const selected = selectDueReconcileOrder({
  now,
  orders: [older, busy],
  audits: [
    audit(orderId, reference, iso(-20 * 60 * 1000)),
    audit(orderId, reference, iso(-15 * 60 * 1000)),
    audit(orderId, reference, iso(-10 * 60 * 1000)),
    audit(thirdId, busy.supplier_reference ?? '', iso(-16 * 60 * 1000)),
  ],
});
check('the order with fewer attempts is selected before a busier older order', selected?.id === thirdId);

let reconciled: string[] = [];
const tick = await runReconcileTick({
  enabled: true,
  now,
  load: async () => ({
    orders: [older, newer],
    audits: [],
  }),
  stop: async () => undefined,
  reconcile: async (order) => {
    reconciled.push(order.id);
  },
});
check('one tick reconciles one due order', tick.lookups === 1 && reconciled.join(',') === orderId);

let disabledLoads = 0;
const disabledTick = await runReconcileTick({
  enabled: false,
  now,
  load: async () => {
    disabledLoads += 1;
    return { orders: [eligible], audits: [] };
  },
  stop: async () => undefined,
  reconcile: async () => {
    reconciled.push('disabled');
  },
});
check('a disabled flag performs no load and no lookup', disabledLoads === 0 && disabledTick.lookups === 0);

const cappedOrder = candidate(orderId, reference, iso(-30 * 60 * 1000));
const freshOrder = candidate(otherId, otherReference, iso(-10 * 60 * 1000));
let stopped: string[] = [];
reconciled = [];
const cappedTick = await runReconcileTick({
  enabled: true,
  now,
  load: async () => ({ orders: [cappedOrder, freshOrder], audits: eight }),
  stop: async (order) => {
    stopped.push(order.id);
  },
  reconcile: async (order) => {
    reconciled.push(order.id);
  },
});
check('a capped order is stopped without a lookup while another due order is checked', stopped.join(',') === orderId && reconciled.join(',') === otherId && cappedTick.lookups === 1);

const hot = candidate(orderId, reference, iso(-3 * 60 * 60 * 1000));
const waiting = candidate(otherId, otherReference, iso(-20 * 60 * 1000));
const firstPage = accumulateReconcilePage({
  now,
  retained: [],
  retainedAudits: [],
  stops: [],
  batch: [hot],
  batchAudits: [audit(orderId, reference, iso(-1000))],
  limit: 50,
});
const secondPage = accumulateReconcilePage({
  now,
  retained: firstPage.retained,
  retainedAudits: firstPage.audits,
  stops: firstPage.stops,
  batch: [waiting],
  batchAudits: [],
  limit: 50,
});
const cappedPage = accumulateReconcilePage({
  now,
  retained: [],
  retainedAudits: [],
  stops: [],
  batch: [cappedOrder],
  batchAudits: eight,
  limit: 1,
});
const dueAfterCap = accumulateReconcilePage({
  now,
  retained: cappedPage.retained,
  retainedAudits: cappedPage.audits,
  stops: cappedPage.stops,
  batch: [freshOrder],
  batchAudits: [],
  limit: 1,
});
check(
  'capped orders do not fill the page ahead of a later due order',
  !cappedPage.full && cappedPage.stops.length === 1 && dueAfterCap.retained[0]?.id === otherId,
);

function scanId(index: number) {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

function scanRows(count: number, start = 0) {
  return Array.from({ length: count }, (_, offset) => {
    const index = start + offset;
    return candidate(scanId(index), `bt_${index.toString(16).padStart(32, '0')}`, iso(-((count + start) - index) * 1000));
  });
}

function pageAfter(rows: ReconcileCandidate[], after: { createdAt: string; id: string } | null, limit: number) {
  const start = after
    ? rows.findIndex((order) => order.created_at > after.createdAt || (order.created_at === after.createdAt && order.id > after.id))
    : 0;
  if (start < 0) {
    return [];
  }
  return rows.slice(start, start + limit);
}

async function scanFixture(rows: ReconcileCandidate[], audits: ReconcileAuditRecord[], cursor: { createdAt: string; id: string } | null) {
  return scanReconcileOrders({
    now,
    cursor,
    scanLimit: 2000,
    pageSize: 50,
    dueLimit: 50,
    fetchPage: async (after, limit) => pageAfter(rows, after, limit),
    fetchAudits: async (orders) => audits.filter((entry) => orders.some((order) => order.id === entry.target_id)),
  });
}

const parked = scanRows(2001);
const reachable = candidate(otherId, otherReference, iso(1000));
const parkedAudits = parked.map((order) => audit(order.id, order.supplier_reference ?? '', iso(-60_000), 'reconcile_stopped'));
const firstPass = await scanFixture([...parked, reachable], parkedAudits, null);
const secondPass = await scanFixture([...parked, reachable], parkedAudits, firstPass.cursor);
const reached = selectDueReconcileOrder({ now, orders: secondPass.orders, audits: secondPass.audits });
check(
  'a due order behind more than 2000 stopped orders is selected on a later bounded tick',
  firstPass.examined === 2000 &&
    firstPass.orders.length === 0 &&
    firstPass.cursor !== null &&
    secondPass.examined <= 2000 &&
    reached?.id === otherId,
);

const normalRows = [older, busy];
const normalAudits = [
  audit(orderId, reference, iso(-20 * 60 * 1000)),
  audit(orderId, reference, iso(-15 * 60 * 1000)),
  audit(orderId, reference, iso(-10 * 60 * 1000)),
  audit(thirdId, busy.supplier_reference ?? '', iso(-16 * 60 * 1000)),
];
const normalPass = await scanFixture(normalRows, normalAudits, null);
const normalChoice = selectDueReconcileOrder({ now, orders: normalPass.orders, audits: normalPass.audits });
const normalAgain = await scanFixture(normalRows, normalAudits, normalPass.cursor);
const normalChoiceAgain = selectDueReconcileOrder({ now, orders: normalAgain.orders, audits: normalAgain.audits });
check(
  'a fully scanned set keeps the fair order and starts the next tick at the beginning',
  normalChoice?.id === thirdId && normalPass.cursor === null && normalChoiceAgain?.id === thirdId,
);

const earlyDue = candidate(otherId, otherReference, iso(-4000 * 1000));
const wrappedRows = [earlyDue, ...parked];
const wrappedCursor = { createdAt: parked[parked.length - 1].created_at, id: parked[parked.length - 1].id };
const wrappedPass = await scanFixture(wrappedRows, parkedAudits, wrappedCursor);
const wrappedChoice = selectDueReconcileOrder({ now, orders: wrappedPass.orders, audits: wrappedPass.audits });
check(
  'the scan wraps to a due order that sits before the cursor',
  wrappedPass.wrapped && wrappedPass.examined <= 2000 && wrappedChoice?.id === earlyDue.id,
);
const paged = selectDueReconcileOrder({ now, orders: secondPage.retained, audits: secondPage.audits });
check('an order waiting out its backoff cannot hide another due order', firstPage.retained.length === 0 && paged?.id === otherId);

let gateRelease: (() => void) | undefined;
const gate = new Promise<void>((resolve) => {
  gateRelease = resolve;
});
let overlapped = 0;
const scheduler = createReconcileScheduler({
  intervalMs: AUTO_RECONCILE_TICK_MS,
  schedule: () => undefined,
  runTick: async () => {
    overlapped += 1;
    await gate;
  },
});
const firstTick = scheduler.tick();
const secondTick = scheduler.tick();
await Promise.resolve();
check('an overlapping tick does not start', scheduler.started === 1 && secondTick === undefined && overlapped === 1 && scheduler.running);
gateRelease?.();
await firstTick;

let logged = '';
const thrown = createReconcileScheduler({
  intervalMs: AUTO_RECONCILE_TICK_MS,
  schedule: () => undefined,
  log: (message) => {
    logged = message;
  },
  runTick: async () => {
    throw new Error('boom');
  },
});
await thrown.tick();
check('a tick exception is contained', logged === 'boom' && !thrown.running);

const reconcileSource = readFileSync(join(root, 'supabase/functions/_shared/autoReconcile.ts'), 'utf8');
const fulfillmentSource = readFileSync(join(root, 'supabase/functions/fulfill-topup/index.ts'), 'utf8');
const adminSource = readFileSync(join(root, 'supabase/functions/admin-fulfillment-action/index.ts'), 'utf8');
const webhookSource = readFileSync(join(root, 'supabase/functions/stripe-webhook/index.ts'), 'utf8');
const automaticSource = readFileSync(join(root, 'supabase/functions/_shared/autoFulfillment.ts'), 'utf8');
const loopSource = readFileSync(join(root, 'deploy/self-hosted/functions/main/auto-reconcile-loop.ts'), 'utf8');
const routerSource = readFileSync(join(root, 'deploy/self-hosted/functions/main/index.ts'), 'utf8');
const composeSource = readFileSync(join(root, 'deploy/self-hosted/docker-compose.yml'), 'utf8');
const productionExample = readFileSync(join(root, 'deploy/self-hosted/.env.example'), 'utf8');
const sandboxExample = readFileSync(join(root, 'deploy/self-hosted/.env.sandbox.example'), 'utf8');
const recoveryMigration = readFileSync(join(root, 'supabase/migrations/20261210_000018_boulio_paid_fulfillment_recovery.sql'), 'utf8');
const auditMigration = readFileSync(join(root, 'supabase/migrations/20260707_000007_create_fulfillment_action_logs.sql'), 'utf8');

function sliceFunction(source: string, name: string) {
  const start = source.indexOf(`async function ${name}`);
  const next = source.indexOf('\nasync function ', start + 1);
  return source.slice(start, next === -1 ? source.length : next);
}

const statusSlice = sliceFunction(fulfillmentSource, 'checkPendingSupplierStatus');
const reconcileSlice = sliceFunction(fulfillmentSource, 'runAutomaticStatusReconcile');
check('minimum tick interval is 30 seconds', AUTO_RECONCILE_TICK_MS === 30_000 && loopSource.includes('AUTO_RECONCILE_TICK_MS') && !loopSource.includes('setInterval'));
check(
  'status reconciliation reuses Check Status and does not post or claim',
  statusSlice.includes('runCheckStatusReconciliation') &&
    !statusSlice.includes('callDtOne(') &&
    !statusSlice.includes('claimTopUpFulfillment') &&
    !statusSlice.includes('recoverTopUpFulfillment') &&
    !statusSlice.includes('method: "POST"') &&
    reconcileSlice.includes('executeReconcileAttempt') &&
    reconcileSlice.includes('isAutoReconcileEnabled') &&
    !reconcileSource.includes('claim_topup_fulfillment') &&
    !reconcileSource.includes('recover_topup_fulfillment') &&
    !reconcileSource.includes('callDtOne'),
);
const finalizeSql = recoveryMigration.slice(recoveryMigration.lastIndexOf('create or replace function public.finalize_topup_fulfillment'));
const finalizeSet = finalizeSql.slice(finalizeSql.indexOf('set'), finalizeSql.indexOf('where'));
check(
  'finalization keeps payment fields and the stored supplier reference',
  finalizeSet.includes('supplier_reference = o.supplier_reference') &&
    !finalizeSet.includes('payment_status') &&
    !finalizeSet.includes('stripe_payment_intent_id') &&
    !finalizeSet.includes('amount_usd'),
);
check(
  'manual Check Status and manual recovery remain',
  fulfillmentSource.includes('mode === "check_status"') &&
    fulfillmentSource.includes('claimSupplierRecovery') &&
    fulfillmentSource.includes('recover_topup_fulfillment') &&
    adminSource.includes("'check_status'") &&
    adminSource.includes("'live_manual'"),
);
check(
  'automatic first-send stays outside reconcile and does not recover',
  !webhookSource.includes('BOULIO_AUTO_RECONCILE') &&
    automaticSource.includes('mode: "automatic"') &&
    !automaticSource.includes('recover_topup_fulfillment') &&
    routerSource.includes('startAutoFulfillmentLoop'),
);
check(
  'the selector reads beta-authorized paid or refunded pending and stale processing references',
  reconcileSource.includes('buildDueBetaReconcileOrderQuery') &&
    reconcileSource.includes('supplier_status.eq.processing') &&
    reconcileSource.includes('AUTO_RECONCILE_STALE_CLAIM_SECONDS') &&
    loopSource.includes('buildDueBetaReconcileOrderQuery') &&
    loopSource.includes('BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS') &&
    loopSource.includes('mode: \'reconcile\'') &&
    !loopSource.includes('supplier_status=eq.not_sent') &&
    !loopSource.includes('payment_status=eq.paid&status=eq.processing'),
);
check(
  'fulfill-topup reconcile requires the beta allowlist and loads refund fields',
  fulfillmentSource.includes('isAutoReconcileBetaOrderAuthorized') &&
    fulfillmentSource.includes('BETA_ORDER_UNAUTHORIZED') &&
    fulfillmentSource.includes('BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS') &&
    fulfillmentSource.includes('refunded_amount_usd') &&
    reconcileSlice.includes('executeReconcileAttempt'),
);
check(
  'the flag defaults off in the router, compose, and env examples',
  routerSource.includes('startAutoReconcileLoop') &&
    routerSource.includes("'BOULIO_AUTO_RECONCILE'") &&
    routerSource.includes("'BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS'") &&
    composeSource.includes('BOULIO_AUTO_RECONCILE: ${BOULIO_AUTO_RECONCILE:-disabled}') &&
    composeSource.includes('BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS: ${BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS:-}') &&
    productionExample.includes('BOULIO_AUTO_RECONCILE=disabled') &&
    productionExample.includes('BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS=') &&
    sandboxExample.includes('BOULIO_AUTO_RECONCILE=disabled') &&
    sandboxExample.includes('BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS='),
);
check(
  'activation docs cover Experiment #003 without weakening production defaults',
  readFileSync(join(root, 'docs/auto-reconcile-activation.md'), 'utf8').includes('Experiment #003') &&
    readFileSync(join(root, 'docs/auto-reconcile-activation.md'), 'utf8').includes('BOULIO_AUTO_RECONCILE=disabled') &&
    readFileSync(join(root, 'docs/auto-fulfillment-activation.md'), 'utf8').includes('completed fulfillment intent means automatic submission finished'),
);
check(
  'implementation files do not name the reserved sandbox order',
  ![reconcileSource, fulfillmentSource, loopSource, routerSource].some((source) => source.includes('bfbdf962')),
);
check(
  'the audit action column accepts auto_reconcile without a new migration',
  auditMigration.includes('action text not null') &&
    auditMigration.includes('admin_user_id uuid,') &&
    auditMigration.includes('supplier_reference text') &&
    !/check\s*\([^)]*action/i.test(auditMigration) &&
    !readdirSync(join(root, 'supabase/migrations')).some((name) => name.includes('auto_reconcile')),
);

const container = 'boulio-auto-reconcile-pg';
spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
const started = spawnSync(
  'docker',
  ['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=sandbox', '-e', 'POSTGRES_DB=postgres', 'postgres:17-alpine'],
  { encoding: 'utf8' },
);
check('audit schema database started', started.status === 0);
if (started.status === 0) {
  try {
    let stable = 0;
    let ready = false;
    for (let attemptNumber = 0; attemptNumber < 40; attemptNumber += 1) {
      const probe = spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-tA', '-c', 'select 1'], { encoding: 'utf8' });
      stable = probe.status === 0 && probe.stdout.trim() === '1' ? stable + 1 : 0;
      if (stable >= 2) {
        ready = true;
        break;
      }
      spawnSync('sleep', ['0.4']);
    }
    check('audit schema database accepted connections', ready);
    if (ready) {
      const applied = spawnSync(
        'docker',
        ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'],
        { input: auditMigration, encoding: 'utf8' },
      );
      check('existing audit migration applies unchanged', applied.status === 0);
      const inserted = spawnSync(
        'docker',
        ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA'],
        {
          input: `
            insert into public.fulfillment_action_logs (
              action, target_id, order_status_before, supplier_status_before,
              order_status_after, supplier_status_after, ok, response_code, supplier_reference
            ) values (
              'auto_reconcile', '${orderId}', 'processing', 'pending',
              'processing', 'pending', false, 'SUPPLIER_PENDING', '${reference}'
            )
            returning action || '|' || coalesce(admin_user_id::text, 'none') || '|' || supplier_reference;
          `,
          encoding: 'utf8',
        },
      );
      check(
        'auto_reconcile can be stored without an admin user or a migration',
        inserted.status === 0 && inserted.stdout.trim().startsWith(`auto_reconcile|none|${reference}`),
      );
    }
  } finally {
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  }
}

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log('automatic reconciliation checks passed');
