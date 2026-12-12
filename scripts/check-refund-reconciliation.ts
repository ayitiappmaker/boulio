import { readFileSync } from 'node:fs';

import {
  centsToUsd,
  evaluateManualRefundReconciliation,
  evaluateRefundApplication,
  isFulfillmentBlockedByRefund,
  usdToCents,
} from '../supabase/functions/_shared/refundReconciliation.ts';
import { buildTopUpTransactionReceipt } from '../src/lib/transactionReceipt.ts';
import { fulfillmentPreparationDecision } from '../supabase/functions/_shared/supplierRecovery.ts';

const migration = readFileSync('supabase/migrations/20261212_000022_boulio_stripe_refund_reconciliation.sql', 'utf8');
const webhook = readFileSync('supabase/functions/stripe-webhook/index.ts', 'utf8');
const topupOrders = readFileSync('src/lib/topupOrders.ts', 'utf8');
let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

const orderBase = {
  id: '7d19b7d6-c9a2-4428-9b52-2d95b9904fd4',
  totalUsd: 5.99,
  paymentStatus: 'paid',
  stripePaymentIntentId: 'pi_test_existing',
  refundedAmountUsd: 0,
  supplierStatus: 'failed',
  lastRefundEventCreated: null as number | null,
};

check('5.99 USD is 599 cents', usdToCents(5.99) === 599 && centsToUsd(599) === 5.99);

{
  const full = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 599,
    cumulativeRefundedCents: 599,
    stripeEventId: 'evt_full',
    stripeRefundId: 're_full',
    stripeEventCreated: 100,
    order: orderBase,
  });
  check(
    'full $5.99 refund applies and marks refunded',
    full.ok && full.code === 'APPLY' && full.nextRefundedAmountUsd === 5.99 && full.paymentStatus === 'refunded'
  );
}

{
  const partial = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 500,
    cumulativeRefundedCents: 500,
    stripeEventId: 'evt_partial',
    stripeRefundId: 're_partial',
    stripeEventCreated: 100,
    order: orderBase,
  });
  check(
    'partial $5.00 refund keeps payment paid with cumulative amount',
    partial.ok &&
      partial.code === 'APPLY' &&
      partial.nextRefundedAmountUsd === 5 &&
      partial.paymentStatus === 'paid'
  );
}

{
  const first = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 200,
    cumulativeRefundedCents: 200,
    stripeEventId: 'evt_p1',
    stripeRefundId: 're_p1',
    stripeEventCreated: 100,
    order: orderBase,
  });
  const second = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 399,
    cumulativeRefundedCents: 599,
    stripeEventId: 'evt_p2',
    stripeRefundId: 're_p2',
    stripeEventCreated: 200,
    order: {
      ...orderBase,
      refundedAmountUsd: first.ok ? first.nextRefundedAmountUsd : 0,
      lastRefundEventCreated: 100,
    },
  });
  check(
    'multiple partial refunds accumulate to a full refund',
    first.ok &&
      first.nextRefundedAmountUsd === 2 &&
      second.ok &&
      second.nextRefundedAmountUsd === 5.99 &&
      second.paymentStatus === 'refunded'
  );
}

{
  const first = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 599,
    cumulativeRefundedCents: 599,
    stripeEventId: 'evt_dup',
    stripeRefundId: 're_dup',
    stripeEventCreated: 100,
    order: orderBase,
  });
  const replay = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 599,
    cumulativeRefundedCents: 599,
    stripeEventId: 'evt_dup',
    stripeRefundId: 're_dup',
    stripeEventCreated: 100,
    order: {
      ...orderBase,
      refundedAmountUsd: 5.99,
      paymentStatus: 'refunded',
      lastRefundEventCreated: 100,
    },
  });
  const stale = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 100,
    cumulativeRefundedCents: 100,
    stripeEventId: 'evt_old',
    stripeRefundId: 're_old',
    stripeEventCreated: 50,
    order: {
      ...orderBase,
      refundedAmountUsd: 5.99,
      paymentStatus: 'refunded',
      lastRefundEventCreated: 100,
    },
  });
  check(
    'duplicate and out-of-order events are protected',
    first.ok &&
      replay.ok &&
      replay.code === 'IDEMPOTENT_REPLAY' &&
      !stale.ok &&
      stale.code === 'OUT_OF_ORDER_STALE'
  );
}

check(
  'incorrect payment identity is rejected',
  !evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_other',
    currency: 'usd',
    refundAmountCents: 599,
    cumulativeRefundedCents: 599,
    stripeEventId: 'evt_bad_pi',
    stripeRefundId: 're_bad_pi',
    stripeEventCreated: 1,
    order: orderBase,
  }).ok
);

check(
  'incorrect currency is rejected',
  !evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'htg',
    refundAmountCents: 599,
    cumulativeRefundedCents: 599,
    stripeEventId: 'evt_bad_cur',
    stripeRefundId: 're_bad_cur',
    stripeEventCreated: 1,
    order: orderBase,
  }).ok
);

check(
  'incorrect/invalid amount is rejected',
  !evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 0,
    cumulativeRefundedCents: 0,
    stripeEventId: 'evt_bad_amt',
    stripeRefundId: 're_bad_amt',
    stripeEventCreated: 1,
    order: orderBase,
  }).ok
);

check(
  'refund exceeding original payment is rejected',
  !evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 600,
    cumulativeRefundedCents: 600,
    stripeEventId: 'evt_over',
    stripeRefundId: 're_over',
    stripeEventCreated: 1,
    order: orderBase,
  }).ok
);

{
  const deliveredConflict = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 599,
    cumulativeRefundedCents: 599,
    stripeEventId: 'evt_conflict',
    stripeRefundId: 're_conflict',
    stripeEventCreated: 1,
    order: { ...orderBase, supplierStatus: 'successful' },
  });
  check(
    'refund against delivered supplier is flagged as conflict',
    deliveredConflict.ok && deliveredConflict.conflict && deliveredConflict.conflictReason === 'supplier_delivered'
  );
}

check(
  'refunded order fulfillment and recovery blocked',
  isFulfillmentBlockedByRefund({ paymentStatus: 'refunded', refundedAmountUsd: 5.99 }) &&
    isFulfillmentBlockedByRefund({ paymentStatus: 'paid', refundedAmountUsd: 1 }) &&
    !fulfillmentPreparationDecision(
      {
        payment_status: 'refunded',
        status: 'failed',
        supplier_status: 'failed',
        supplier_reference: 'ext-1',
        recipient_phone: '+50937123456',
        refunded_amount_usd: 5.99,
      },
      'live_manual'
    ).ready &&
    !fulfillmentPreparationDecision(
      {
        payment_status: 'paid',
        status: 'failed',
        supplier_status: 'failed',
        supplier_reference: 'ext-1',
        recipient_phone: '+50937123456',
        refunded_amount_usd: 5.99,
      },
      'check_status'
    ).ready
);

{
  const receipt = buildTopUpTransactionReceipt({
    id: orderBase.id,
    carrier: 'Digicel',
    productName: 'Digicel $5',
    recipientPhone: '+50937123456',
    amountUsd: 5.5,
    serviceFeeUsd: 0.49,
    totalUsd: 5.99,
    status: 'failed',
    paymentStatus: 'refunded',
    supplierStatus: 'failed',
    createdAt: '2026-03-12T12:00:00-05:00',
    refundedAmountUsd: 5.99,
  });
  check(
    'accurate customer receipt preserves failed delivery with full refund',
    receipt?.paymentLabelKey === 'receiptPaymentRefunded' &&
      receipt.deliveryState === 'failed' &&
      receipt.refundStatus === 'full' &&
      receipt.refundedUsd === 5.99
  );
}

check(
  'unauthorized reconciliation rejected',
  !evaluateManualRefundReconciliation({
    orderId: orderBase.id,
    expectedOrderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 599,
    stripeRefundId: 're_manual',
    actorAuthorized: false,
    order: orderBase,
  }).ok
);

check(
  'migration records cumulative refunds and blocks fulfillment/recovery',
  migration.includes('apply_topup_stripe_refund') &&
    migration.includes('reconcile_existing_topup_refund') &&
    migration.includes('refunded_amount_usd') &&
    migration.includes("coalesce(o.refunded_amount_usd, 0) = 0") &&
    migration.includes('topup_payment_refunds')
);

check(
  'webhook verifies signatures and handles refund events',
  webhook.includes('verifyStripeSignature') &&
    webhook.includes('charge.refunded') &&
    webhook.includes('apply_topup_stripe_refund') &&
    webhook.includes('evaluateRefundApplication')
);

check(
  'client exposes authoritative refunded amounts',
  topupOrders.includes('refunded_amount_usd') && topupOrders.includes('refundedAmountUsd')
);

if (failed > 0) {
  console.error(`${failed} refund reconciliation checks failed`);
  process.exit(1);
}

console.log('refund reconciliation checks passed');
