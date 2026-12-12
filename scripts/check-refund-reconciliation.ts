import { readFileSync } from 'node:fs';

import {
  centsToUsd,
  evaluateManualRefundReconciliation,
  evaluateRefundApplication,
  expandChargeRefundedLedgerEntries,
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
  const first = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 200,
    cumulativeRefundedCents: null,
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
    cumulativeRefundedCents: null,
    stripeEventId: 'evt_p2',
    stripeRefundId: 're_p2',
    stripeEventCreated: 200,
    knownRefundIds: ['re_p1'],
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
  const expanded = expandChargeRefundedLedgerEntries({
    eventId: 'evt_charge',
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    amountRefundedCents: 599,
    refunds: [
      {
        id: 're_included',
        amountCents: 599,
        currency: 'usd',
        status: 'succeeded',
        paymentIntentId: 'pi_test_existing',
      },
    ],
    stripeEventCreated: 100,
  });
  const afterIndividual = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 599,
    cumulativeRefundedCents: 599,
    stripeEventId: 'evt_individual',
    stripeRefundId: 're_included',
    stripeEventCreated: 101,
    knownRefundIds: expanded.ok ? expanded.entries.map((entry) => entry.stripeRefundId) : [],
    order: { ...orderBase, refundedAmountUsd: 5.99, paymentStatus: 'refunded' },
  });
  check(
    'charge snapshot then included individual refund is idempotent',
    expanded.ok &&
      expanded.entries.length === 1 &&
      afterIndividual.ok &&
      afterIndividual.code === 'IDEMPOTENT_REPLAY' &&
      afterIndividual.nextRefundedAmountUsd === 5.99
  );
}

{
  const first = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 599,
    cumulativeRefundedCents: null,
    stripeEventId: 'evt_refund_first',
    stripeRefundId: 're_then_charge',
    stripeEventCreated: 100,
    order: orderBase,
  });
  const expanded = expandChargeRefundedLedgerEntries({
    eventId: 'evt_charge_later',
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    amountRefundedCents: 599,
    refunds: [
      {
        id: 're_then_charge',
        amountCents: 599,
        currency: 'usd',
        status: 'succeeded',
        paymentIntentId: 'pi_test_existing',
      },
    ],
    stripeEventCreated: 200,
  });
  const replay = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 599,
    cumulativeRefundedCents: 599,
    stripeEventId: expanded.ok ? expanded.entries[0].stripeEventId : 'x',
    stripeRefundId: 're_then_charge',
    stripeEventCreated: 200,
    knownRefundIds: ['re_then_charge'],
    order: {
      ...orderBase,
      refundedAmountUsd: 5.99,
      paymentStatus: 'refunded',
      lastRefundEventCreated: 100,
    },
  });
  check(
    'individual refund then charge snapshot is idempotent',
    first.ok && expanded.ok && replay.ok && replay.code === 'IDEMPOTENT_REPLAY'
  );
}

{
  const incomplete = expandChargeRefundedLedgerEntries({
    eventId: 'evt_incomplete',
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    amountRefundedCents: 599,
    refunds: [
      {
        id: 're_partial_only',
        amountCents: 200,
        currency: 'usd',
        status: 'succeeded',
        paymentIntentId: 'pi_test_existing',
      },
    ],
    stripeEventCreated: 1,
  });
  check('incomplete charge.refunded refund list is rejected', !incomplete.ok && incomplete.code === 'REFUND_LIST_REQUIRED');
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
    knownRefundIds: ['re_dup'],
    order: {
      ...orderBase,
      refundedAmountUsd: 5.99,
      paymentStatus: 'refunded',
      lastRefundEventCreated: 100,
    },
  });
  const over = evaluateRefundApplication({
    orderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 100,
    cumulativeRefundedCents: null,
    stripeEventId: 'evt_extra',
    stripeRefundId: 're_extra',
    stripeEventCreated: 50,
    knownRefundIds: ['re_dup'],
    order: {
      ...orderBase,
      refundedAmountUsd: 5.99,
      paymentStatus: 'refunded',
      lastRefundEventCreated: 100,
    },
  });
  check(
    'duplicate refund IDs are idempotent and extras cannot exceed payment',
    first.ok &&
      replay.ok &&
      replay.code === 'IDEMPOTENT_REPLAY' &&
      !over.ok &&
      over.code === 'REFUND_EXCEEDS_PAYMENT'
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
  'refunded order blocks new fulfillment but allows check_status',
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
    fulfillmentPreparationDecision(
      {
        payment_status: 'refunded',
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
    actor: null,
    orderPaymentIntentId: 'pi_test_existing',
  }).ok
);

check(
  'authorized manual reconcile requires matching payment intent and refund id',
  evaluateManualRefundReconciliation({
    orderId: orderBase.id,
    expectedOrderId: orderBase.id,
    paymentIntentId: 'pi_test_existing',
    currency: 'usd',
    refundAmountCents: 599,
    stripeRefundId: 're_manual',
    actorAuthorized: true,
    actor: 'operator@boulio.test',
    orderPaymentIntentId: 'pi_test_existing',
  }).ok &&
    !evaluateManualRefundReconciliation({
      orderId: orderBase.id,
      expectedOrderId: orderBase.id,
      paymentIntentId: 'pi_other',
      currency: 'usd',
      refundAmountCents: 599,
      stripeRefundId: 're_manual',
      actorAuthorized: true,
      actor: 'operator@boulio.test',
      orderPaymentIntentId: 'pi_test_existing',
    }).ok
);

check(
  'migration is ledger-only with atomic apply-or-queue and locked sum',
  migration.includes('topup_payment_refunds') &&
    migration.includes('unique (stripe_refund_id)') &&
    migration.includes('for update') &&
    migration.includes('sum(amount_usd)') &&
    migration.includes('apply_or_queue_topup_stripe_refund') &&
    migration.includes('lock_topup_refund_payment_intent') &&
    migration.includes('drain_pending_topup_stripe_refunds') &&
    migration.includes('reconcile_existing_topup_refund') &&
    !migration.includes('p_cumulative_refunded_usd') &&
    migration.includes("coalesce(o.refunded_amount_usd, 0) = 0")
);

check(
  'webhook uses atomic apply-or-queue and retryable refund decisions',
  webhook.includes('verifyStripeSignature') &&
    webhook.includes('charge.refunded') &&
    webhook.includes('apply_or_queue_topup_stripe_refund') &&
    webhook.includes('decideRefundRpcOutcome') &&
    webhook.includes('decideIncompleteChargeRefundList') &&
    webhook.includes('fetchStripeRefundsForCharge') &&
    !webhook.includes('p_cumulative_refunded_usd')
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
