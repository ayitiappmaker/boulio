import {
  collectRefundLedgerEntries,
  decideIncompleteChargeRefundList,
  decideMissingPaymentIntent,
  decideRefundNotSucceededYet,
  decideRefundRpcOutcome,
  mapRefundWebhookDecisionToResponse,
} from '../supabase/functions/_shared/stripeRefundWebhook.ts';
import {
  fetchStripeRefundById,
  verifyExistingStripeRefundForReconcile,
} from '../supabase/functions/_shared/manualRefundReconciliation.ts';

let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

{
  const decision = decideRefundNotSucceededYet();
  const mapped = mapRefundWebhookDecisionToResponse(decision);
  check('non-succeeded refund is acknowledged', mapped.status === 200 && mapped.body.code === 'IGNORED');
}

{
  const decision = decideMissingPaymentIntent();
  const mapped = mapRefundWebhookDecisionToResponse(decision);
  check('missing payment intent is acknowledged as irrelevant', mapped.status === 200 && mapped.body.code === 'IGNORED');
}

{
  const incomplete = decideIncompleteChargeRefundList(false);
  const withStripe = decideIncompleteChargeRefundList(true);
  check(
    'incomplete charge.refunded list is retryable',
    incomplete.status === 503 &&
      incomplete.code === 'REFUND_LIST_REQUIRED' &&
      withStripe.status === 503 &&
      withStripe.needsStripeRefundList === true
  );
}

{
  const collected = collectRefundLedgerEntries({
    eventId: 'evt_charge',
    eventType: 'charge.refunded',
    paymentIntentId: 'pi_1',
    stripeEventCreated: 1,
    currency: 'usd',
    amountRefundedCents: 599,
    amountCents: null,
    refundObjectId: 'ch_1',
    refunds: [
      {
        id: 're_partial',
        amountCents: 200,
        currency: 'usd',
        status: 'succeeded',
        paymentIntentId: 'pi_1',
      },
    ],
  });
  check('incomplete embedded refund list fails closed', !collected.ok && collected.incomplete);
}

{
  const unavailable = decideRefundRpcOutcome({ rpcOk: false, data: null, orderId: 'ord' });
  const malformed = decideRefundRpcOutcome({ rpcOk: true, data: { result: null }, orderId: 'ord' });
  const unexpected = decideRefundRpcOutcome({
    rpcOk: true,
    data: { result: 'payment_not_confirmed' },
    orderId: 'ord',
  });
  const queued = decideRefundRpcOutcome({ rpcOk: true, data: { result: 'queued', order_id: 'ord' } });
  const applied = decideRefundRpcOutcome({
    rpcOk: true,
    data: { result: 'applied', order_id: 'ord', refunded_amount_usd: 5.99, payment_status: 'refunded' },
  });
  const replay = decideRefundRpcOutcome({
    rpcOk: true,
    data: { result: 'idempotent_replay', order_id: 'ord', refunded_amount_usd: 5.99, payment_status: 'refunded' },
  });
  const permanent = decideRefundRpcOutcome({
    rpcOk: true,
    data: { result: 'payment_intent_mismatch', order_id: 'ord' },
  });

  check(
    'RPC unavailable/malformed/unexpected/queued are retryable',
    unavailable.status === 503 &&
      malformed.status === 503 &&
      unexpected.status === 503 &&
      queued.status === 503 &&
      queued.code === 'PAYMENT_NOT_CONFIRMED'
  );
  check(
    'applied and idempotent replay are acknowledged',
    applied.status === 200 &&
      applied.code === 'APPLIED' &&
      replay.status === 200 &&
      replay.code === 'IDEMPOTENT_REPLAY'
  );
  check(
    'permanent validation failures are acknowledged without claiming persistence success beyond code',
    permanent.status === 200 && permanent.code === 'PAYMENT_INTENT_MISMATCH' && permanent.kind === 'ack'
  );
}

{
  const verified = verifyExistingStripeRefundForReconcile({
    orderId: 'ord',
    expectedOrderId: 'ord',
    orderPaymentIntentId: 'pi_1',
    orderTotalUsd: 5.99,
    stripeRefund: {
      id: 're_1',
      status: 'succeeded',
      amountCents: 599,
      currency: 'usd',
      paymentIntentId: 'pi_1',
    },
    actorAuthorized: true,
    actor: 'operator@boulio.test',
  });
  const badStatus = verifyExistingStripeRefundForReconcile({
    orderId: 'ord',
    expectedOrderId: 'ord',
    orderPaymentIntentId: 'pi_1',
    orderTotalUsd: 5.99,
    stripeRefund: {
      id: 're_1',
      status: 'pending',
      amountCents: 599,
      currency: 'usd',
      paymentIntentId: 'pi_1',
    },
    actorAuthorized: true,
    actor: 'operator@boulio.test',
  });
  const unauthorized = verifyExistingStripeRefundForReconcile({
    orderId: 'ord',
    expectedOrderId: 'ord',
    orderPaymentIntentId: 'pi_1',
    orderTotalUsd: 5.99,
    stripeRefund: {
      id: 're_1',
      status: 'succeeded',
      amountCents: 599,
      currency: 'usd',
      paymentIntentId: 'pi_1',
    },
    actorAuthorized: false,
    actor: 'x',
  });
  check(
    'manual reconcile requires succeeded Stripe evidence and authorized actor',
    verified.ok && !badStatus.ok && badStatus.code === 'REFUND_NOT_SUCCEEDED' && !unauthorized.ok
  );
}

async function main() {
  const calls: string[] = [];
  const result = await fetchStripeRefundById({
    stripeSecretKey: 'sk_test_x',
    refundId: 're_existing',
    fetchImpl: async (url, init) => {
      calls.push(`${String(init?.method)}:${String(url)}`);
      return new Response(
        JSON.stringify({
          id: 're_existing',
          status: 'succeeded',
          amount: 599,
          currency: 'usd',
          payment_intent: 'pi_1',
        }),
        { status: 200 }
      );
    },
  });
  check(
    'Stripe refund lookup is read-only GET by refund id',
    result.ok &&
      result.refund.id === 're_existing' &&
      calls.length === 1 &&
      calls[0].startsWith('GET:https://api.stripe.com/v1/refunds/re_existing')
  );

  if (failed > 0) {
    console.error(`${failed} stripe refund webhook behavioral checks failed`);
    process.exit(1);
  }

  console.log('stripe refund webhook behavioral checks passed');
}

void main();
