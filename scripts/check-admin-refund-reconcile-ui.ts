import { readFileSync } from 'node:fs';

import {
  buildReconcileRefundRequest,
  canReconcileExistingStripeRefund,
  canRunAdminCheckStatus,
  canRunAdminDryRun,
  canRunAdminLiveManual,
  canRunUnsafeFulfillmentAction,
  formatPaymentStatusLabel,
  formatRecordedRefundAmount,
  getReconcileRefundMessage,
  getRefundDisplayLabel,
  getUnsafeFulfillmentBlockReason,
  hasRecordedRefund,
  isFullRefund,
  isPartialRefund,
  isReconcileRefundSuccess,
  isRefundInformationAvailable,
  normalizeAdminOrderRefundFields,
  REFUND_INFO_UNAVAILABLE_MESSAGE,
  validateStripeRefundIdInput,
} from '../src/lib/adminRefundReconcileUi.ts';

const adminClient = readFileSync('src/lib/adminFulfillment.ts', 'utf8');
const adminUi = readFileSync('src/app/admin/fulfillment.tsx', 'utf8');
const edge = readFileSync('supabase/functions/admin-fulfillment-action/index.ts', 'utf8');
const helpers = readFileSync('src/lib/adminRefundReconcileUi.ts', 'utf8');

let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

const paidOrder = {
  paymentStatus: 'paid',
  refundedAmountUsd: 0,
  totalUsd: 5.99,
  status: 'paid',
  supplierStatus: 'not_sent' as string | null,
  supplierReference: null as string | null,
};

const partialOrder = {
  ...paidOrder,
  refundedAmountUsd: 2,
  status: 'failed',
  supplierStatus: 'failed',
  supplierReference: 'bt_partial',
};

const fullRefundOrder = {
  ...paidOrder,
  paymentStatus: 'refunded',
  refundedAmountUsd: 5.99,
  status: 'failed',
  supplierStatus: 'failed',
  supplierReference: 'bt_full',
};

check('empty refund id is rejected', validateStripeRefundIdInput('').ok === false);
check('refund id without re_ prefix is rejected', validateStripeRefundIdInput('rf_abc').code === 'REFUND_ID_INVALID');
check(
  'refund id beginning with re_ is accepted',
  validateStripeRefundIdInput('  re_test_123  ').ok === true &&
    validateStripeRefundIdInput('  re_test_123  ').ok &&
    validateStripeRefundIdInput('  re_test_123  ').stripeRefundId === 're_test_123'
);

const payload = buildReconcileRefundRequest('order-1', 're_test_123');
check(
  'authenticated reconciliation request payload uses reconcile_refund + topup_order',
  payload.action === 'reconcile_refund' &&
    payload.target_type === 'topup_order' &&
    payload.target_id === 'order-1' &&
    payload.stripe_refund_id === 're_test_123'
);

check(
  'successful reconciliation response is treated as success',
  isReconcileRefundSuccess({
    ok: true,
    action: 'reconcile_refund',
    code: 'APPLIED',
    message: 'Refund recorded.',
  })
);

check(
  'idempotent replay is treated as successful existing reconciliation',
  isReconcileRefundSuccess({
    ok: true,
    action: 'reconcile_refund',
    code: 'IDEMPOTENT_REPLAY',
    message: 'Already recorded.',
  }) &&
    getReconcileRefundMessage({
      code: 'IDEMPOTENT_REPLAY',
      message: 'Already recorded.',
    }) === 'Already recorded.'
);

check(
  'failed reconciliation is not success',
  !isReconcileRefundSuccess({
    ok: false,
    code: 'REFUND_NOT_FOUND',
    message: 'Stripe refund was not found.',
  })
);

check(
  'ok without APPLIED or IDEMPOTENT_REPLAY is not success',
  !isReconcileRefundSuccess({
    ok: true,
    action: 'reconcile_refund',
    message: 'Missing code.',
  }) &&
    !isReconcileRefundSuccess({
      ok: true,
      code: '',
      message: 'Empty code.',
    }) &&
    !isReconcileRefundSuccess({
      ok: true,
      code: 'UNKNOWN',
      message: 'Unknown code.',
    })
);

check('partial refund display uses paid + refunded amount', isPartialRefund(partialOrder) && formatPaymentStatusLabel(partialOrder) === 'paid (partial refund)');
check('full refund display marks refunded', isFullRefund(fullRefundOrder) && formatPaymentStatusLabel(fullRefundOrder) === 'refunded');
check(
  'refund labels distinguish partial and full',
  getRefundDisplayLabel(partialOrder).includes('Partial') && getRefundDisplayLabel(fullRefundOrder).includes('Full')
);

check('paid order can open reconcile', canReconcileExistingStripeRefund(paidOrder));
check('partially refunded paid order can reconcile again', canReconcileExistingStripeRefund(partialOrder));
check('fully refunded order hides reconcile action', !canReconcileExistingStripeRefund(fullRefundOrder));

check(
  'dry run and live manual are blocked after any recorded refund',
  !canRunAdminDryRun(partialOrder) &&
    !canRunAdminLiveManual(partialOrder) &&
    !canRunAdminDryRun(fullRefundOrder) &&
    !canRunAdminLiveManual(fullRefundOrder) &&
    getUnsafeFulfillmentBlockReason(partialOrder)?.includes('refund')
);

check(
  'check status remains available for refunded orders with supplier refs',
  canRunAdminCheckStatus(partialOrder) && canRunAdminCheckStatus(fullRefundOrder)
);

check(
  'unrefunded paid order can still dry-run and first-send',
  canRunAdminDryRun(paidOrder) && canRunAdminLiveManual(paidOrder) && !hasRecordedRefund(paidOrder)
);

{
  const explicitZero = normalizeAdminOrderRefundFields({ refundedAmountUsd: 0, refundConflict: null });
  const missingField = normalizeAdminOrderRefundFields({ id: 'order-missing' });
  const nullField = normalizeAdminOrderRefundFields({ refundedAmountUsd: null });
  const invalidField = normalizeAdminOrderRefundFields({ refundedAmountUsd: 'not-a-number' });
  const stringZero = normalizeAdminOrderRefundFields({ refundedAmountUsd: '0' });
  const negativeNumeric = normalizeAdminOrderRefundFields({ refundedAmountUsd: -1 });
  const negativeString = normalizeAdminOrderRefundFields({ refundedAmountUsd: '-0.01' });

  check('explicit numeric zero refund stays zero', explicitZero.refundedAmountUsd === 0);
  check('explicit string zero refund stays zero', stringZero.refundedAmountUsd === 0);
  check('missing refundedAmountUsd stays unavailable (null)', missingField.refundedAmountUsd === null);
  check('null refundedAmountUsd stays unavailable', nullField.refundedAmountUsd === null);
  check('invalid refundedAmountUsd stays unavailable', invalidField.refundedAmountUsd === null);
  check('negative numeric refundedAmountUsd is rejected', negativeNumeric.refundedAmountUsd === null);
  check('negative string refundedAmountUsd is rejected', negativeString.refundedAmountUsd === null);
}

{
  const negativeOrder = {
    ...paidOrder,
    refundedAmountUsd: -2.5 as number | null,
  };

  check('negative refund amount is not available refund information', !isRefundInformationAvailable(negativeOrder));
  check(
    'fulfillment stays disabled for negative refund amounts',
    !canRunUnsafeFulfillmentAction(negativeOrder) &&
      !canRunAdminDryRun(negativeOrder) &&
      !canRunAdminLiveManual(negativeOrder) &&
      getUnsafeFulfillmentBlockReason(negativeOrder) === REFUND_INFO_UNAVAILABLE_MESSAGE
  );
}

{
  const unavailableOrder = {
    ...paidOrder,
    refundedAmountUsd: null as number | null,
  };

  check('missing refund info is not treated as an explicit zero refund', !isRefundInformationAvailable(unavailableOrder));
  check(
    'unsafe fulfillment is blocked when refund info is unavailable',
    !canRunUnsafeFulfillmentAction(unavailableOrder) &&
      !canRunAdminDryRun(unavailableOrder) &&
      !canRunAdminLiveManual(unavailableOrder)
  );
  check(
    'unavailable refund info shows refresh guidance',
    getUnsafeFulfillmentBlockReason(unavailableOrder) === REFUND_INFO_UNAVAILABLE_MESSAGE &&
      formatRecordedRefundAmount(unavailableOrder) === 'Unavailable' &&
      getRefundDisplayLabel(unavailableOrder) === 'Unavailable'
  );
  check('reconcile stays hidden until refund info is available', !canReconcileExistingStripeRefund(unavailableOrder));
  check(
    'check status still works when refund info is missing but supplier ref exists',
    canRunAdminCheckStatus({
      ...unavailableOrder,
      supplierStatus: 'failed',
      supplierReference: 'bt_missing_refund',
    })
  );
}

check(
  'admin UI surfaces unavailable refund messaging',
  adminUi.includes('Refund information is unavailable. Refresh to reload this order before fulfilling.') &&
    adminUi.includes('formatRecordedRefundAmount') &&
    adminUi.includes('isRefundInformationAvailable') &&
    helpers.includes('REFUND_INFO_UNAVAILABLE_MESSAGE') &&
    helpers.includes('isRefundInformationAvailable') &&
    !helpers.includes('Number(raw.refundedAmountUsd ?? 0)')
);

check(
  'admin client posts reconcile_refund through admin-fulfillment-action with session bearer',
  adminClient.includes("/functions/v1/admin-fulfillment-action") &&
    adminClient.includes("action: 'reconcile_refund'") &&
    adminClient.includes('Authorization: `Bearer ${session.access_token}`') &&
    adminClient.includes('runAdminRefundReconcile') &&
    !adminClient.includes('STRIPE_SECRET') &&
    !adminClient.includes('SERVICE_ROLE') &&
    !adminClient.includes('FULFILLMENT_ADMIN_SECRET')
);

check(
  'admin UI exposes Reconcile Stripe Refund modal copy and controls',
  adminUi.includes('Reconcile Stripe Refund') &&
    adminUi.includes('This records an existing Stripe refund. It does not issue a new refund.') &&
    adminUi.includes('Confirm Reconciliation') &&
    adminUi.includes('Cancel') &&
    adminUi.includes('Original payment') &&
    adminUi.includes('Recorded refund') &&
    adminUi.includes('Refund conflict') &&
    adminUi.includes('runAdminRefundReconcile') &&
    adminUi.includes('validateStripeRefundIdInput') &&
    adminUi.includes('actionLoading')
);

check(
  'list contract returns refundedAmountUsd and refundConflict',
  edge.includes('refunded_amount_usd,refund_conflict') &&
    edge.includes('refundedAmountUsd: Number(row.refunded_amount_usd ?? 0)') &&
    edge.includes('refundConflict: row.refund_conflict ?? null')
);

check(
  'edge still owns reconcile_refund authorization and does not create Stripe refunds from the UI client',
  edge.includes("action === 'reconcile_refund'") &&
    helpers.includes("startsWith('re_')") &&
    !adminUi.includes('stripe.refunds.create') &&
    !adminClient.includes('stripe.refunds.create')
);

check(
  'existing administrator access denial path remains in the authenticated client',
  adminClient.includes("code: 'ADMIN_ACCESS_DENIED'") &&
    adminClient.includes('You do not have access to this page.') &&
    edge.includes('ADMIN_ACCESS_DENIED')
);

if (failed) {
  console.error(`${failed} admin refund reconcile UI checks failed`);
  process.exit(1);
}

console.log('admin refund reconcile UI checks passed');
