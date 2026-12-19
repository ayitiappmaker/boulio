// Supabase Edge Function: stripe-webhook
//
// Stripe webhook with an explicit test/live environment guard.
// Required environment variables:
// - SUPABASE_URL
// - SUPABASE_SERVICE_ROLE_KEY
// - STRIPE_WEBHOOK_SECRET
// - STRIPE_EXPECTED_LIVEMODE
//
// Stripe webhook events are the source of truth for payment completion once
// test checkout is enabled. This function verifies the webhook signature and
// applies idempotent status updates. The first verified paid transition
// enqueues a durable topup_fulfillment_intent inside confirm_topup_payment.
// Supplier submission is handled by the main auto-fulfillment worker outside
// this webhook request. This handler never calls DT One.
// A native top-up payment is marked paid only by payment_intent.succeeded after
// the stored total, amount received, currency, order, owner, and PaymentIntent
// all match. A hosted Checkout session still uses the same confirmation
// function when that session is the order's only payable object.

import {
  acknowledgeTopupPayment,
  evaluateTopupCheckoutCompleted,
  evaluateTopupPaymentIntentSucceeded,
  parseExpectedLivemode,
  stripeKeyMatchesExpectedMode,
  usdToCents,
  verifyStripeSignature,
} from '../_shared/paymentIntegrity.ts';
import {
  centsToUsd,
  normalizeRefundCurrency,
  type StripeRefundItem,
} from '../_shared/refundReconciliation.ts';
import { fetchStripeRefundsForCharge } from '../_shared/manualRefundReconciliation.ts';
import {
  collectRefundLedgerEntries,
  decideIncompleteChargeRefundList,
  decideMissingPaymentIntent,
  decideRefundNotSucceededYet,
  decideRefundRpcOutcome,
  mapRefundWebhookDecisionToResponse,
} from '../_shared/stripeRefundWebhook.ts';

type StripeWebhookEvent =
  | 'checkout.session.completed'
  | 'payment_intent.succeeded'
  | 'payment_intent.payment_failed'
  | 'checkout.session.expired'
  | 'charge.refunded'
  | 'refund.updated'
  | 'refund.created'
  | string;

type StripeEventPayload = {
  id?: string;
  type?: StripeWebhookEvent;
  livemode?: boolean;
  created?: number;
  data?: {
    object?: StripeEventObject;
  };
};

type StripeEventObject = {
  id?: string;
  livemode?: boolean;
  payment_status?: string;
  status?: string;
  amount_total?: number | null;
  amount?: number | null;
  amount_received?: number | null;
  amount_refunded?: number | null;
  currency?: string | null;
  payment_intent?: string | { id?: string | null } | null;
  charge?: string | { id?: string | null } | null;
  metadata?: Record<string, string | undefined>;
  request?: { id?: string | null } | null;
  refunds?: {
    data?: Array<{
      id?: string;
      amount?: number | null;
      currency?: string | null;
      status?: string | null;
      payment_intent?: string | { id?: string | null } | null;
    }>;
  } | null;
};

type PaymentTargetType = 'topup_order' | 'data_request';

type TopUpOrderRow = {
  id: string;
  user_id: string;
  status: string;
  payment_status: string;
  supplier_status: string;
  supplier_reference: string | null;
  recipient_phone: string;
  total_usd: number | string;
  refunded_amount_usd?: number | string | null;
  last_refund_event_created?: number | string | null;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
};

type DataRequestRow = {
  id: string;
  request_code: string;
  public_status: string;
  internal_status: string;
  payment_status: string;
  fulfillment_status: string;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, stripe-signature',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const JSON_HEADERS = {
  'Content-Type': 'application/json',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return jsonResponse(200, { ok: true }, corsHeaders);
  }

  if (req.method !== 'POST') {
    return jsonResponse(405, { ok: false, code: 'METHOD_NOT_ALLOWED' }, corsHeaders);
  }

  const baseUrl = Deno.env.get('SUPABASE_URL')?.trim().replace(/\/$/, '');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET')?.trim();
  const expectedLivemode = parseExpectedLivemode(Deno.env.get('STRIPE_EXPECTED_LIVEMODE'));

  if (!baseUrl || !serviceRoleKey || !webhookSecret || expectedLivemode === null) {
    return jsonResponse(500, { ok: false, code: 'WEBHOOK_NOT_CONFIGURED' }, corsHeaders);
  }

  const stripeEnvironment = expectedLivemode ? 'live' : 'test';

  const rawBody = await req.text();
  const signature = req.headers.get('stripe-signature');
  const verified = await verifyStripeSignature(rawBody, signature, webhookSecret);
  if (!verified.ok) {
    return jsonResponse(400, { ok: false, code: verified.code }, corsHeaders);
  }

  const event = parseStripeEvent(rawBody);
  if (!event?.type || typeof event.livemode !== 'boolean') {
    return jsonResponse(400, { ok: false, code: 'INVALID_STRIPE_EVENT_MODE' }, corsHeaders);
  }

  if (event.livemode !== expectedLivemode) {
    return jsonResponse(400, { ok: false, code: 'STRIPE_MODE_MISMATCH' }, corsHeaders);
  }

  const eventObject = event.data?.object ?? {};
  const metadata = normalizeMetadata(eventObject.metadata);

  if (event.type.startsWith('charge.dispute.')) {
    return await handleCommercialFundingDispute(
      baseUrl,
      serviceRoleKey,
      eventObject,
      metadata,
      event.id ?? null,
      typeof event.created === 'number' ? event.created : null,
      stripeEnvironment
    );
  }


  // Commercial funding must never fall through to consumer
  // order or data-request payment handlers.
  if (
    metadata.target_type === 'commercial_funding' &&
    event.type !== 'charge.refunded' &&
    event.type !== 'refund.created' &&
    event.type !== 'refund.updated'
  ) {
    if (
      metadata.environment !== stripeEnvironment
    ) {
      return jsonResponse(
        400,
        { ok: false, code: 'COMMERCIAL_FUNDING_MODE_MISMATCH' },
        corsHeaders
      );
    }

    if (event.type === 'payment_intent.succeeded') {
      return await handleCommercialFundingSucceeded(
        baseUrl,
        serviceRoleKey,
        eventObject,
        metadata,
        stripeEnvironment
      );
    }

    if (event.type === 'payment_intent.canceled') {
      return await handleCommercialFundingCanceled(
        baseUrl,
        serviceRoleKey,
        eventObject,
        metadata,
        stripeEnvironment
      );
    }

    if (event.type === 'payment_intent.payment_failed') {
      return jsonResponse(
        200,
        { ok: true, code: 'FUNDING_NOT_CREDITED' },
        corsHeaders
      );
    }

    if (
      event.type.startsWith('refund.') ||
      event.type === 'charge.refunded' ||
      event.type.startsWith('charge.dispute.')
    ) {
      return jsonResponse(
        503,
        {
          ok: false,
          code: 'COMMERCIAL_REVERSAL_RECONCILIATION_REQUIRED'
        },
        corsHeaders
      );
    }

    return jsonResponse(
      200,
      { ok: true, code: 'COMMERCIAL_EVENT_IGNORED' },
      corsHeaders
    );
  }


  if (event.type === 'charge.refunded' || event.type === 'refund.updated' || event.type === 'refund.created') {
    return await handleStripeRefundEvent(
      baseUrl,
      serviceRoleKey,
      event.id ?? null,
      event.type,
      eventObject,
      metadata,
      typeof event.created === 'number' ? event.created : null,
      stripeEnvironment
    );
  }

  const targetType = metadata.target_type as PaymentTargetType | undefined;
  const targetId = metadata.target_id?.trim() ?? '';

  if (!targetType || !targetId) {
    return jsonResponse(200, { ok: true, code: 'IGNORED', message: 'Missing payment target metadata.' }, corsHeaders);
  }

  switch (event.type) {
    case 'checkout.session.completed':
      return await handleCheckoutSessionCompleted(baseUrl, serviceRoleKey, eventObject, metadata, targetType, targetId, stripeEnvironment);
    case 'payment_intent.succeeded':
      return await handlePaymentIntentSucceeded(baseUrl, serviceRoleKey, eventObject, metadata, targetType, targetId, stripeEnvironment);
    case 'payment_intent.payment_failed':
      return await handlePaymentFailed(baseUrl, serviceRoleKey, targetType, targetId, eventObject, metadata, stripeEnvironment);
    case 'checkout.session.expired':
      return await handleCheckoutExpired(baseUrl, serviceRoleKey, targetType, targetId, eventObject, metadata, stripeEnvironment);
    default:
      return jsonResponse(200, { ok: true, code: 'IGNORED', message: 'Event ignored.' }, corsHeaders);
  }
});

async function handleCheckoutSessionCompleted(
  baseUrl: string,
  serviceRoleKey: string,
  eventObject: StripeEventObject,
  metadata: Record<string, string>,
  targetType: PaymentTargetType,
  targetId: string,
  stripeEnvironment: 'test' | 'live'
) {
  if (metadata.environment !== stripeEnvironment || eventObject.payment_status !== 'paid') {
    return jsonResponse(200, { ok: true, code: 'IGNORED', message: 'Checkout session is not eligible.' }, corsHeaders);
  }

  const sessionId = eventObject.id?.trim() ?? null;
  const paymentIntentId = normalizePaymentIntentId(eventObject.payment_intent);

  if (targetType === 'topup_order') {
    const orderLookup = await fetchTopUpOrderById(baseUrl, serviceRoleKey, targetId);
    if (!orderLookup.ok) {
      return jsonResponse(503, { ok: false, code: 'ORDER_LOOKUP_UNAVAILABLE' }, corsHeaders);
    }
    const order = orderLookup.order;
    const decision = evaluateTopupCheckoutCompleted({
      paymentStatus: eventObject.payment_status,
      metadata,
      sessionId,
      paymentIntentId,
      amountTotal: eventObject.amount_total,
      currency: eventObject.currency,
      expectedCents: order ? usdToCents(order.total_usd) : null,
      environment: stripeEnvironment,
    });
    if (!decision.confirm || !decision.orderId || !decision.userId || !decision.sessionId || decision.amountCents == null) {
      return jsonResponse(decision.httpStatus, { ok: decision.ok, code: decision.code, message: decision.message }, corsHeaders);
    }

    const confirmedRpc = await callRpc<{
      result?: string;
      payment_status?: string;
      refunded_amount_usd?: number;
    }>(baseUrl, serviceRoleKey, 'confirm_topup_payment', {
      p_order_id: decision.orderId,
      p_user_id: decision.userId,
      p_session_id: decision.sessionId,
      p_payment_intent_id: decision.paymentIntentId,
      p_amount_cents: decision.amountCents,
      p_currency: decision.currency,
    });
    if (!confirmedRpc.ok) {
      return jsonResponse(503, { ok: false, code: 'CONFIRM_RPC_UNAVAILABLE' }, corsHeaders);
    }
    const confirmed = confirmedRpc.data;
    const response = acknowledgeTopupPayment(confirmed);
    // Durable fulfillment intent is enqueued inside confirm_topup_payment.
    return jsonResponse(response.httpStatus, { ok: response.ok, code: response.code }, corsHeaders);
  }

  const requestRow = await fetchDataRequestByIdOrCode(baseUrl, serviceRoleKey, targetId);
  if (!requestRow) {
    return jsonResponse(200, { ok: true, code: 'IGNORED', message: 'Request not found.' }, corsHeaders);
  }

  if (isPaidOrProcessingDataRequest(requestRow)) {
    return jsonResponse(200, { ok: true, code: 'ALREADY_PROCESSED' }, corsHeaders);
  }

  await updateDataRequest(baseUrl, serviceRoleKey, requestRow.id, {
    payment_status: 'paid',
    public_status: 'paid',
    internal_status: 'processing',
    paid_at: new Date().toISOString(),
    stripe_checkout_session_id: sessionId,
    stripe_payment_intent_id: paymentIntentId,
    payment_provider: 'stripe',
  });

  return jsonResponse(200, { ok: true, code: 'REQUEST_UPDATED' }, corsHeaders);
}

async function handlePaymentIntentSucceeded(
  baseUrl: string,
  serviceRoleKey: string,
  eventObject: StripeEventObject,
  metadata: Record<string, string>,
  targetType: PaymentTargetType,
  targetId: string,
  stripeEnvironment: 'test' | 'live'
) {
  if (metadata.environment !== stripeEnvironment) {
    return jsonResponse(200, { ok: true, code: 'IGNORED' }, corsHeaders);
  }

  const paymentIntentId = eventObject.id?.trim() ?? null;
  const sessionId = metadata.checkout_session_id?.trim() ?? null;

  if (targetType === 'topup_order') {
    const orderLookup = await fetchTopUpOrderById(baseUrl, serviceRoleKey, targetId);
    if (!orderLookup.ok) {
      return jsonResponse(503, { ok: false, code: 'ORDER_LOOKUP_UNAVAILABLE' }, corsHeaders);
    }
    const order = orderLookup.order;
    const decision = evaluateTopupPaymentIntentSucceeded({
      status: eventObject.status,
      metadata,
      paymentIntentId,
      amount: eventObject.amount,
      amountReceived: eventObject.amount_received,
      currency: eventObject.currency,
      expectedCents: order ? usdToCents(order.total_usd) : null,
      environment: stripeEnvironment,
    });
    if (!decision.confirm || !decision.orderId || !decision.userId || !decision.paymentIntentId || decision.amountCents == null) {
      return jsonResponse(decision.httpStatus, { ok: decision.ok, code: decision.code, message: decision.message }, corsHeaders);
    }

    const confirmedRpc = await callRpc<{
      result?: string;
      payment_status?: string;
      refunded_amount_usd?: number;
    }>(baseUrl, serviceRoleKey, 'confirm_topup_payment', {
      p_order_id: decision.orderId,
      p_user_id: decision.userId,
      p_session_id: null,
      p_payment_intent_id: decision.paymentIntentId,
      p_amount_cents: decision.amountCents,
      p_currency: decision.currency,
    });
    if (!confirmedRpc.ok) {
      return jsonResponse(503, { ok: false, code: 'CONFIRM_RPC_UNAVAILABLE' }, corsHeaders);
    }
    const confirmed = confirmedRpc.data;
    const response = acknowledgeTopupPayment(confirmed);
    // Durable fulfillment intent is enqueued inside confirm_topup_payment.
    return jsonResponse(response.httpStatus, { ok: response.ok, code: response.code }, corsHeaders);
  }

  const requestRow = await fetchDataRequestByIdOrCode(baseUrl, serviceRoleKey, targetId);
  if (!requestRow) {
    return jsonResponse(200, { ok: true, code: 'IGNORED' }, corsHeaders);
  }

  if (isPaidOrProcessingDataRequest(requestRow)) {
    return jsonResponse(200, { ok: true, code: 'ALREADY_PROCESSED' }, corsHeaders);
  }

  await updateDataRequest(baseUrl, serviceRoleKey, requestRow.id, {
    payment_status: 'paid',
    public_status: 'paid',
    internal_status: 'processing',
    paid_at: new Date().toISOString(),
    stripe_checkout_session_id: sessionId ?? requestRow.stripe_checkout_session_id,
    stripe_payment_intent_id: paymentIntentId,
    payment_provider: 'stripe',
  });

  return jsonResponse(200, { ok: true, code: 'REQUEST_UPDATED' }, corsHeaders);
}

async function handlePaymentFailed(
  baseUrl: string,
  serviceRoleKey: string,
  targetType: PaymentTargetType,
  targetId: string,
  eventObject: StripeEventObject,
  metadata: Record<string, string>,
  stripeEnvironment: 'test' | 'live'
) {
  if (metadata.environment !== stripeEnvironment) {
    return jsonResponse(200, { ok: true, code: 'IGNORED' }, corsHeaders);
  }

  if (targetType === 'topup_order') {
    const orderLookup = await fetchTopUpOrderById(baseUrl, serviceRoleKey, targetId);
    if (!orderLookup.ok) {
      return jsonResponse(503, { ok: false, code: 'ORDER_LOOKUP_UNAVAILABLE' }, corsHeaders);
    }
    if (orderLookup.order?.payment_status === 'paid' || orderLookup.order?.payment_status === 'refunded') {
      return jsonResponse(200, { ok: true, code: 'ALREADY_PROCESSED' }, corsHeaders);
    }

    return jsonResponse(
      200,
      { ok: true, code: 'IGNORED', message: 'A failed payment does not change a top-up order.' },
      corsHeaders
    );
  }

  const requestRow = await fetchDataRequestByIdOrCode(baseUrl, serviceRoleKey, targetId);
  if (!requestRow || requestRow.payment_status === 'paid') {
    return jsonResponse(200, { ok: true, code: 'ALREADY_PROCESSED' }, corsHeaders);
  }

  await updateDataRequest(baseUrl, serviceRoleKey, requestRow.id, {
    payment_status: 'failed',
    internal_status: 'failed',
    stripe_payment_intent_id: normalizePaymentIntentId(eventObject.payment_intent) ?? requestRow.stripe_payment_intent_id,
    payment_provider: 'stripe',
  });

  return jsonResponse(200, { ok: true, code: 'REQUEST_FAILED' }, corsHeaders);
}

async function handleCheckoutExpired(
  baseUrl: string,
  serviceRoleKey: string,
  targetType: PaymentTargetType,
  targetId: string,
  eventObject: StripeEventObject,
  metadata: Record<string, string>,
  stripeEnvironment: 'test' | 'live'
) {
  if (metadata.environment !== stripeEnvironment) {
    return jsonResponse(200, { ok: true, code: 'IGNORED' }, corsHeaders);
  }

  if (targetType === 'topup_order') {
    const sessionId = eventObject.id?.trim() ?? '';
    if (!sessionId) {
      return jsonResponse(200, { ok: true, code: 'IGNORED' }, corsHeaders);
    }

    const expiredRpc = await callRpc<{ result?: string }>(baseUrl, serviceRoleKey, 'expire_topup_checkout', {
      p_order_id: targetId,
      p_session_id: sessionId,
    });
    if (!expiredRpc.ok) {
      return jsonResponse(503, { ok: false, code: 'EXPIRE_RPC_UNAVAILABLE' }, corsHeaders);
    }
    const expired = expiredRpc.data;
    if (expired?.result === 'already_paid') {
      return jsonResponse(200, { ok: true, code: 'ALREADY_PROCESSED' }, corsHeaders);
    }
    if (expired?.result === 'expired') {
      return jsonResponse(200, { ok: true, code: 'ORDER_EXPIRED' }, corsHeaders);
    }

    return jsonResponse(200, { ok: true, code: 'IGNORED' }, corsHeaders);
  }

  const requestRow = await fetchDataRequestByIdOrCode(baseUrl, serviceRoleKey, targetId);
  if (!requestRow || requestRow.payment_status === 'paid') {
    return jsonResponse(200, { ok: true, code: 'ALREADY_PROCESSED' }, corsHeaders);
  }

  await updateDataRequest(baseUrl, serviceRoleKey, requestRow.id, {
    public_status: 'expired',
    internal_status: 'cancelled',
    payment_status: 'unpaid',
    fulfillment_status: 'not_started',
    stripe_checkout_session_id: normalizeCheckoutSessionId(eventObject) ?? requestRow.stripe_checkout_session_id,
    payment_provider: 'stripe',
  });

  return jsonResponse(200, { ok: true, code: 'REQUEST_EXPIRED' }, corsHeaders);
}

function parseStripeEvent(rawBody: string): StripeEventPayload | null {
  if (!rawBody.trim()) {
    return null;
  }

  try {
    return JSON.parse(rawBody) as StripeEventPayload;
  } catch {
    return null;
  }
}

async function handleStripeRefundEvent(
  baseUrl: string,
  serviceRoleKey: string,
  eventId: string | null,
  eventType: string,
  eventObject: StripeEventObject,
  metadata: Record<string, string>,
  stripeEventCreated: number | null,
  stripeEnvironment: 'test' | 'live'
) {
  if (!eventId) {
    return jsonResponse(400, { ok: false, code: 'INVALID_STRIPE_EVENT' }, corsHeaders);
  }

  if (
    eventObject.livemode !== (stripeEnvironment === 'live')
  ) {
    return jsonResponse(
      503,
      { ok: false, code: 'REFUND_EVENT_MODE_MISMATCH' },
      corsHeaders
    );
  }

  if (eventType === 'refund.created' || eventType === 'refund.updated') {
    if (eventObject.status && eventObject.status !== 'succeeded') {
      const decision = decideRefundNotSucceededYet();
      const mapped = mapRefundWebhookDecisionToResponse(decision);
      return jsonResponse(mapped.status, mapped.body, corsHeaders);
    }
  }

  const paymentIntentId =
    normalizePaymentIntentId(eventObject.payment_intent) ??
    normalizePaymentIntentId(eventObject.refunds?.data?.[0]?.payment_intent);
  if (!paymentIntentId) {
    const decision = decideMissingPaymentIntent();
    const mapped = mapRefundWebhookDecisionToResponse(decision);
    return jsonResponse(mapped.status, mapped.body, corsHeaders);
  }

  const commercialLookup =
    await fetchCommercialFundingByPaymentIntent(
      baseUrl,
      serviceRoleKey,
      paymentIntentId,
      stripeEnvironment
    );

  if (!commercialLookup.ok) {
    return jsonResponse(
      503,
      { ok: false, code: 'COMMERCIAL_FUNDING_LOOKUP_UNAVAILABLE' },
      corsHeaders
    );
  }

  const commercialFunding = commercialLookup.funding;

  if (
    !commercialFunding &&
    metadata.target_type === 'commercial_funding'
  ) {
    return jsonResponse(
      503,
      { ok: false, code: 'COMMERCIAL_FUNDING_UNRESOLVED' },
      corsHeaders
    );
  }

  if (
    commercialFunding &&
    (
      (metadata.target_type &&
       metadata.target_type !== 'commercial_funding') ||
      (metadata.target_id &&
       metadata.target_id !== commercialFunding.id) ||
      (metadata.environment &&
       metadata.environment !== stripeEnvironment)
    )
  ) {
    return jsonResponse(
      503,
      { ok: false, code: 'REFUND_TARGET_CONFLICT' },
      corsHeaders
    );
  }

  const metadataTargetId = metadata.target_id?.trim() ?? '';
  const metadataTargetType = metadata.target_type as PaymentTargetType | undefined;
  const orderLookup =
    commercialFunding
      ? { ok: true as const, order: null }
      : metadataTargetType === 'topup_order' && metadataTargetId
      ? await fetchTopUpOrderById(baseUrl, serviceRoleKey, metadataTargetId)
      : await fetchTopUpOrderByPaymentIntent(baseUrl, serviceRoleKey, paymentIntentId);

  if (!orderLookup.ok) {
    return jsonResponse(503, { ok: false, code: 'ORDER_LOOKUP_UNAVAILABLE' }, corsHeaders);
  }

  const order = orderLookup.order;
  let refundItems = mapStripeRefundItems(eventObject, paymentIntentId);
  let entries = collectRefundLedgerEntries({
    eventId,
    eventType,
    paymentIntentId,
    stripeEventCreated,
    currency: eventObject.currency,
    amountRefundedCents:
      typeof eventObject.amount_refunded === 'number' ? eventObject.amount_refunded : null,
    amountCents: typeof eventObject.amount === 'number' ? eventObject.amount : null,
    refundObjectId: eventObject.id?.trim() ?? null,
    refunds: refundItems,
  });

  if (!entries.ok && entries.incomplete) {
    const stripeSecretKey = Deno.env.get('STRIPE_SECRET_KEY')?.trim() ?? '';
    const chargeId = normalizeChargeId(eventObject);
    if (
      chargeId &&
      stripeKeyMatchesExpectedMode(
        stripeSecretKey,
        stripeEnvironment === 'live'
      )
    ) {
      const fetched = await fetchStripeRefundsForCharge({
        stripeSecretKey,
        chargeId,
      });
      if (!fetched.ok) {
        const decision = decideIncompleteChargeRefundList(true);
        const mapped = mapRefundWebhookDecisionToResponse(decision);
        return jsonResponse(mapped.status, mapped.body, corsHeaders);
      }
      refundItems = fetched.refunds.map((item) => ({
        id: item.id,
        amountCents: item.amountCents,
        currency: item.currency,
        status: item.status,
        paymentIntentId: item.paymentIntentId ?? paymentIntentId,
      }));
      entries = collectRefundLedgerEntries({
        eventId,
        eventType,
        paymentIntentId,
        stripeEventCreated,
        currency: eventObject.currency,
        amountRefundedCents:
          typeof eventObject.amount_refunded === 'number' ? eventObject.amount_refunded : null,
        amountCents: typeof eventObject.amount === 'number' ? eventObject.amount : null,
        refundObjectId: eventObject.id?.trim() ?? null,
        refunds: refundItems,
      });
    } else {
      const decision = decideIncompleteChargeRefundList(Boolean(stripeSecretKey));
      const mapped = mapRefundWebhookDecisionToResponse(decision);
      return jsonResponse(mapped.status, mapped.body, corsHeaders);
    }
  }

  if (!entries.ok) {
    if (entries.code === 'REFUND_LIST_REQUIRED') {
      const decision = decideIncompleteChargeRefundList(false);
      const mapped = mapRefundWebhookDecisionToResponse(decision);
      return jsonResponse(mapped.status, mapped.body, corsHeaders);
    }
    return jsonResponse(503, {
      ok: false,
      code: entries.code,
      message: 'Unresolved refund event evidence.',
    }, corsHeaders);
  }

  if (commercialFunding) {
    if (
      commercialFunding.stripe_environment !== stripeEnvironment ||
      eventObject.livemode !== (stripeEnvironment === 'live') ||
      eventObject.currency !== 'usd'
    ) {
      return jsonResponse(
        503,
        { ok: false, code: 'COMMERCIAL_REFUND_EVIDENCE_MISMATCH' },
        corsHeaders
      );
    }

    if (
      eventType !== 'charge.refunded' &&
      eventObject.status !== 'succeeded'
    ) {
      return jsonResponse(
        503,
        { ok: false, code: 'COMMERCIAL_REFUND_STATUS_UNRESOLVED' },
        corsHeaders
      );
    }

    for (const entry of entries.entries) {
      if (
        entry.paymentIntentId !== paymentIntentId ||
        entry.currency !== 'usd' ||
        !Number.isSafeInteger(entry.amountCents) ||
        entry.amountCents <= 0
      ) {
        return jsonResponse(
          503,
          { ok: false, code: 'INVALID_COMMERCIAL_REFUND_EVIDENCE' },
          corsHeaders
        );
      }

      const applied = await callRpc<string>(
        baseUrl,
        serviceRoleKey,
        'commercial_apply_funding_refund',
        {
          p_funding_id: commercialFunding.id,
          p_refund_id: entry.stripeRefundId,
          p_event_id: entry.stripeEventId,
          p_payment_intent_id: entry.paymentIntentId,
          p_amount_cents: entry.amountCents,
          p_currency: 'usd',
          p_environment: stripeEnvironment,
        }
      );

      if (
        !applied.ok ||
        typeof applied.data !== 'string' ||
        !/^[0-9a-f-]{36}$/i.test(applied.data)
      ) {
        return jsonResponse(
          503,
          { ok: false, code: 'COMMERCIAL_REFUND_RETRY_REQUIRED' },
          corsHeaders
        );
      }
    }

    return jsonResponse(
      200,
      { ok: true, code: 'COMMERCIAL_REFUND_RECONCILED' },
      corsHeaders
    );
  }

  let lastDecision = decideRefundRpcOutcome({ rpcOk: false, data: null, orderId: order?.id ?? null });

  for (const entry of entries.entries) {
    const applied = await callRpc<{
      result?: string;
      order_id?: string;
      refunded_amount_usd?: number;
      payment_status?: string;
      refund_conflict?: string | null;
    }>(baseUrl, serviceRoleKey, 'apply_or_queue_topup_stripe_refund', {
      p_order_id: order?.id ?? null,
      p_stripe_event_id: entry.stripeEventId,
      p_stripe_refund_id: entry.stripeRefundId,
      p_stripe_payment_intent_id: entry.paymentIntentId,
      p_amount_usd: centsToUsd(entry.amountCents),
      p_currency: entry.currency || 'usd',
      p_stripe_event_created: entry.stripeEventCreated,
    });

    lastDecision = decideRefundRpcOutcome({
      rpcOk: applied.ok,
      data: applied.ok ? applied.data : null,
      orderId: order?.id ?? null,
    });

    if (lastDecision.kind !== 'ack' || (lastDecision.code !== 'APPLIED' && lastDecision.code !== 'IDEMPOTENT_REPLAY')) {
      const mapped = mapRefundWebhookDecisionToResponse(lastDecision);
      return jsonResponse(mapped.status, mapped.body, corsHeaders);
    }
  }

  const mapped = mapRefundWebhookDecisionToResponse(lastDecision);
  return jsonResponse(mapped.status, mapped.body, corsHeaders);
}

function mapStripeRefundItems(eventObject: StripeEventObject, paymentIntentId: string): StripeRefundItem[] {
  return (eventObject.refunds?.data ?? [])
    .map((item) => ({
      id: item.id?.trim() ?? '',
      amountCents: typeof item.amount === 'number' ? item.amount : 0,
      currency: normalizeRefundCurrency(item.currency ?? eventObject.currency),
      status: item.status ?? null,
      paymentIntentId: normalizePaymentIntentId(item.payment_intent) ?? paymentIntentId,
    }))
    .filter((item) => item.id);
}

function normalizeChargeId(eventObject: StripeEventObject) {
  if (typeof eventObject.id === 'string' && eventObject.id.startsWith('ch_')) {
    return eventObject.id.trim();
  }
  if (typeof eventObject.charge === 'string') {
    return eventObject.charge.trim() || null;
  }
  if (eventObject.charge && typeof eventObject.charge === 'object') {
    return eventObject.charge.id?.trim() || null;
  }
  return null;
}

async function fetchTopUpOrderByPaymentIntent(baseUrl: string, serviceRoleKey: string, paymentIntentId: string) {
  return fetchTopUpOrder(
    baseUrl,
    serviceRoleKey,
    `stripe_payment_intent_id=eq.${encodeURIComponent(paymentIntentId)}`
  );
}

async function fetchTopUpOrderById(baseUrl: string, serviceRoleKey: string, orderId: string) {
  return fetchTopUpOrder(baseUrl, serviceRoleKey, `id=eq.${encodeURIComponent(orderId)}`);
}

async function fetchTopUpOrder(baseUrl: string, serviceRoleKey: string, filter: string) {
  try {
    const response = await fetch(
      `${baseUrl}/rest/v1/topup_orders?${filter}&select=id,user_id,status,payment_status,supplier_status,supplier_reference,recipient_phone,total_usd,refunded_amount_usd,last_refund_event_created,stripe_checkout_session_id,stripe_payment_intent_id&limit=1`,
      {
        headers: buildServiceHeaders(serviceRoleKey),
      }
    );

    if (!response.ok) {
      return { ok: false as const, order: null };
    }

    const rows = (await response.json().catch(() => null)) as TopUpOrderRow[] | null;
    if (!rows) {
      return { ok: false as const, order: null };
    }
    return { ok: true as const, order: rows[0] ?? null };
  } catch {
    return { ok: false as const, order: null };
  }
}

async function fetchDataRequestByIdOrCode(baseUrl: string, serviceRoleKey: string, targetId: string) {
  const byId = await fetchDataRequest(baseUrl, serviceRoleKey, `id=eq.${encodeURIComponent(targetId)}`);
  if (byId) {
    return byId;
  }

  return fetchDataRequest(baseUrl, serviceRoleKey, `request_code=eq.${encodeURIComponent(targetId)}`);
}

async function fetchDataRequest(baseUrl: string, serviceRoleKey: string, filter: string) {
  const response = await fetch(
    `${baseUrl}/rest/v1/data_requests?${filter}&select=id,request_code,public_status,internal_status,payment_status,fulfillment_status,stripe_checkout_session_id,stripe_payment_intent_id&limit=1`,
    {
      headers: buildServiceHeaders(serviceRoleKey),
    }
  );

  if (!response.ok) {
    return null;
  }

  const rows = (await response.json().catch(() => [])) as DataRequestRow[];
  return rows[0] ?? null;
}

async function updateDataRequest(
  baseUrl: string,
  serviceRoleKey: string,
  requestId: string,
  patch: Record<string, string | null>
) {
  await fetch(`${baseUrl}/rest/v1/data_requests?id=eq.${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    headers: buildServiceHeaders(serviceRoleKey),
    body: JSON.stringify(patch),
  });
}

function normalizeMetadata(metadata?: Record<string, string | undefined> | null) {
  const next: Record<string, string> = {};
  Object.entries(metadata ?? {}).forEach(([key, value]) => {
    if (typeof value === 'string' && value.trim()) {
      next[key] = value.trim();
    }
  });

  return next;
}

function normalizePaymentIntentId(paymentIntent: string | { id?: string | null } | null | undefined) {
  if (!paymentIntent) {
    return null;
  }

  if (typeof paymentIntent === 'string') {
    return paymentIntent.trim() || null;
  }

  return paymentIntent.id?.trim() || null;
}

function normalizeCheckoutSessionId(eventObject: StripeEventObject) {
  return eventObject.id?.trim() || null;
}

function isPaidOrProcessingTopUpOrder(order: TopUpOrderRow) {
  return order.payment_status === 'paid' || order.status === 'processing' || order.status === 'completed';
}

function isPaidOrProcessingDataRequest(row: DataRequestRow) {
  return (
    row.payment_status === 'paid' ||
    row.public_status === 'paid' ||
    row.internal_status === 'processing' ||
    row.internal_status === 'completed'
  );
}

async function callRpc<T>(
  baseUrl: string,
  serviceRoleKey: string,
  name: string,
  args: Record<string, unknown>
): Promise<{ ok: true; data: T | null } | { ok: false }> {
  try {
    const response = await fetch(`${baseUrl}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: buildServiceHeaders(serviceRoleKey),
      body: JSON.stringify(args),
    });

    if (!response.ok) {
      return { ok: false };
    }

    return { ok: true, data: (await response.json().catch(() => null)) as T | null };
  } catch {
    return { ok: false };
  }
}

function buildServiceHeaders(serviceRoleKey: string) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
  };
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      ...JSON_HEADERS,
    },
  });
}


async function handleCommercialFundingSucceeded(
  baseUrl: string,
  serviceRoleKey: string,
  eventObject: StripeEventObject,
  metadata: Record<string, string>,
  stripeEnvironment: 'test' | 'live'
) {
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const fundingId = metadata.target_id?.trim() ?? '';
  const accountId = metadata.account_id?.trim() ?? '';
  const userId = metadata.user_id?.trim() ?? '';
  const intentId = eventObject.id?.trim() ?? '';
  const amount = eventObject.amount;
  const amountReceived = eventObject.amount_received;

  if (
    eventObject.status !== 'succeeded' ||
    eventObject.livemode !== (stripeEnvironment === 'live') ||
    eventObject.currency !== 'usd' ||
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    amountReceived !== amount ||
    !uuidPattern.test(fundingId) ||
    !uuidPattern.test(accountId) ||
    !uuidPattern.test(userId) ||
    !/^pi_[A-Za-z0-9]+$/.test(intentId)
  ) {
    return jsonResponse(
      400,
      { ok: false, code: 'INVALID_FUNDING_PAYMENT_EVIDENCE' },
      corsHeaders
    );
  }

  const confirmed = await callRpc<string>(
    baseUrl,
    serviceRoleKey,
    'commercial_confirm_funding',
    {
      p_funding_id: fundingId,
      p_user_id: userId,
      p_account_id: accountId,
      p_payment_intent_id: intentId,
      p_amount_cents: amountReceived,
      p_currency: 'usd',
      p_environment: stripeEnvironment,
    }
  );

  if (
    !confirmed.ok ||
    typeof confirmed.data !== 'string' ||
    !uuidPattern.test(confirmed.data)
  ) {
    return jsonResponse(
      503,
      { ok: false, code: 'FUNDING_CONFIRMATION_UNAVAILABLE' },
      corsHeaders
    );
  }

  return jsonResponse(
    200,
    { ok: true, code: 'FUNDING_CREDIT_CONFIRMED' },
    corsHeaders
  );
}


async function fetchCommercialFundingByPaymentIntent(
  baseUrl: string,
  serviceRoleKey: string,
  paymentIntentId: string,
  stripeEnvironment: 'test' | 'live'
): Promise<
  | {
      ok: true;
      funding: {
        id: string;
        stripe_environment: string;
      } | null;
    }
  | { ok: false }
> {
  try {
    const query = new URLSearchParams({
      stripe_payment_intent_id: `eq.${paymentIntentId}`,
      select: 'id,stripe_environment',
      limit: '2',
    });

    const response = await fetch(
      `${baseUrl}/rest/v1/commercial_credit_fundings?${query}`,
      { headers: buildServiceHeaders(serviceRoleKey) }
    );

    if (!response.ok) {
      return { ok: false };
    }

    const rows = await response.json();

    if (!Array.isArray(rows) || rows.length > 1) {
      return { ok: false };
    }

    const funding = rows[0] ?? null;

    if (
      funding &&
      (
        typeof funding.id !== 'string' ||
        funding.stripe_environment !== stripeEnvironment
      )
    ) {
      return { ok: false };
    }

    return {
      ok: true,
      funding,
    };
  } catch {
    return { ok: false };
  }
}


async function handleCommercialFundingDispute(
  baseUrl: string,
  serviceRoleKey: string,
  eventObject: StripeEventObject,
  metadata: Record<string, string>,
  eventId: string | null,
  eventCreated: number | null,
  stripeEnvironment: 'test' | 'live'
) {
  const respond = (status: number, code: string) =>
    jsonResponse(
      status,
      { ok: status >= 200 && status < 300, code },
      corsHeaders
    );

  if (
    eventObject.livemode !== undefined &&
    eventObject.livemode !== (stripeEnvironment === 'live')
  ) {
    return respond(503, 'DISPUTE_EVENT_MODE_MISMATCH');
  }

  const disputeId = eventObject.id?.trim() ?? '';
  let paymentIntentId =
    normalizePaymentIntentId(eventObject.payment_intent);

  // Some dispute events identify only the affected charge.
  // Resolve that charge using Stripe's read-only API.
  if (!paymentIntentId) {
    const chargeId = normalizeChargeId(eventObject);
    const stripeSecretKey =
      Deno.env.get('STRIPE_SECRET_KEY')?.trim() ?? '';

    if (
      !chargeId ||
      !/^ch_[A-Za-z0-9]+$/.test(chargeId) ||
      !stripeKeyMatchesExpectedMode(
        stripeSecretKey,
        stripeEnvironment === 'live'
      )
    ) {
      return respond(503, 'DISPUTE_PAYMENT_IDENTITY_UNRESOLVED');
    }

    try {
      const response = await fetch(
        'https://api.stripe.com/v1/charges/' +
          encodeURIComponent(chargeId),
        {
          headers: {
            Authorization: `Bearer ${stripeSecretKey}`,
          },
        }
      );

      if (!response.ok) {
        return respond(503, 'DISPUTE_CHARGE_LOOKUP_UNAVAILABLE');
      }

      const charge = await response.json();

      if (
        charge.id !== chargeId ||
        charge.livemode !== (stripeEnvironment === 'live')
      ) {
        return respond(503, 'DISPUTE_CHARGE_MISMATCH');
      }

      paymentIntentId =
        normalizePaymentIntentId(charge.payment_intent);

    } catch {
      return respond(503, 'DISPUTE_CHARGE_LOOKUP_UNAVAILABLE');
    }
  }

  if (
    !paymentIntentId ||
    !/^pi_[A-Za-z0-9]+$/.test(paymentIntentId)
  ) {
    return respond(503, 'DISPUTE_PAYMENT_IDENTITY_UNRESOLVED');
  }

  const lookup =
    await fetchCommercialFundingByPaymentIntent(
      baseUrl,
      serviceRoleKey,
      paymentIntentId,
      stripeEnvironment
    );

  if (!lookup.ok) {
    return respond(503, 'COMMERCIAL_FUNDING_LOOKUP_UNAVAILABLE');
  }

  const funding = lookup.funding;

  if (!funding) {
    // Check whether this is an existing consumer payment.
    const consumer = await fetchTopUpOrderByPaymentIntent(
      baseUrl,
      serviceRoleKey,
      paymentIntentId
    );

    if (!consumer.ok) {
      return respond(503, 'DISPUTE_TARGET_LOOKUP_UNAVAILABLE');
    }

    if (
      consumer.order &&
      metadata.target_type !== 'commercial_funding'
    ) {
      return respond(200, 'IGNORED');
    }

    return respond(503, 'DISPUTE_FUNDING_UNRESOLVED');
  }

  if (
    (metadata.target_type &&
      metadata.target_type !== 'commercial_funding') ||
    (metadata.target_id &&
      metadata.target_id !== funding.id) ||
    (metadata.environment &&
      metadata.environment !== stripeEnvironment)
  ) {
    return respond(503, 'DISPUTE_TARGET_CONFLICT');
  }

  const amount = eventObject.amount;

  if (
    !/^dp_[A-Za-z0-9]+$/.test(disputeId) ||
    !eventId ||
    eventCreated === null ||
    !Number.isSafeInteger(eventCreated) ||
    eventCreated <= 0 ||
    eventObject.currency !== 'usd' ||
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    funding.stripe_environment !== stripeEnvironment
  ) {
    return respond(503, 'INVALID_COMMERCIAL_DISPUTE_EVIDENCE');
  }

  // Retrieve current Stripe evidence before applying an outcome.
  // This prevents stale webhook snapshots from reversing a
  // dispute that has already been resolved.

  const stripeSecretKey =
    Deno.env.get('STRIPE_SECRET_KEY')?.trim() ?? '';

  if (!stripeKeyMatchesExpectedMode(
        stripeSecretKey,
        stripeEnvironment === 'live'
      )) {
    return respond(503, 'DISPUTE_VERIFICATION_UNAVAILABLE');
  }

  let currentDispute;

  try {
    const response = await fetch(
      'https://api.stripe.com/v1/disputes/' +
        encodeURIComponent(disputeId),
      {
        headers: {
          Authorization: `Bearer ${stripeSecretKey}`,
        },
      }
    );

    if (!response.ok) {
      return respond(503, 'DISPUTE_VERIFICATION_UNAVAILABLE');
    }

    currentDispute = await response.json();

  } catch {
    return respond(503, 'DISPUTE_VERIFICATION_UNAVAILABLE');
  }

  if (
    currentDispute.id !== disputeId ||
    currentDispute.livemode !== (stripeEnvironment === 'live') ||
    currentDispute.currency !== 'usd' ||
    currentDispute.amount !== amount ||
    normalizePaymentIntentId(currentDispute.payment_intent)
      !== paymentIntentId
  ) {
    return respond(503, 'DISPUTE_VERIFICATION_MISMATCH');
  }

  let status: 'open' | 'won' | 'lost';

  switch (currentDispute.status) {
    case 'won':
      status = 'won';
      break;

    case 'lost':
      status = 'lost';
      break;

    case 'needs_response':
    case 'under_review':
    case 'warning_needs_response':
    case 'warning_under_review':
      status = 'open';
      break;

    default:
      return respond(503, 'DISPUTE_STATUS_REQUIRES_REVIEW');
  }

  const reconciled = await callRpc<string>(
    baseUrl,
    serviceRoleKey,
    'commercial_reconcile_funding_dispute',
    {
      p_funding_id: funding.id,
      p_dispute_id: disputeId,
      p_event_id: eventId,
      p_event_created: eventCreated,
      p_payment_intent_id: paymentIntentId,
      p_amount_cents: amount,
      p_currency: 'usd',
      p_environment: stripeEnvironment,
      p_status: status,
    }
  );

  if (
    !reconciled.ok ||
    typeof reconciled.data !== 'string' ||
    !/^[0-9a-f-]{36}$/i.test(reconciled.data)
  ) {
    return respond(503, 'DISPUTE_RECONCILIATION_UNAVAILABLE');
  }

  // A returned dispute ID does not prove reconciliation.
  // Verify the persisted outcome before acknowledging Stripe.

  try {
    const query = new URLSearchParams({
      id: `eq.${reconciled.data}`,
      funding_id: `eq.${funding.id}`,
      select: 'status,reconciliation_status',
      limit: '1',
    });

    const response = await fetch(
      `${baseUrl}/rest/v1/commercial_funding_disputes?${query}`,
      { headers: buildServiceHeaders(serviceRoleKey) }
    );

    if (!response.ok) {
      return respond(503, 'DISPUTE_RECONCILIATION_UNAVAILABLE');
    }

    const rows = await response.json();
    const saved = rows[0];

    if (!saved || saved.status !== status) {
      return respond(503, 'DISPUTE_RECONCILIATION_UNAVAILABLE');
    }

    if (status === 'open') {
      return respond(200, 'COMMERCIAL_DISPUTE_RESTRICTED');
    }

    if (saved.reconciliation_status !== 'reconciled') {
      return respond(503, 'COMMERCIAL_DISPUTE_REVIEW_REQUIRED');
    }

    return respond(200, 'COMMERCIAL_DISPUTE_RECONCILED');

  } catch {
    return respond(503, 'DISPUTE_RECONCILIATION_UNAVAILABLE');
  }
}


async function handleCommercialFundingCanceled(
  baseUrl: string,
  serviceRoleKey: string,
  eventObject: StripeEventObject,
  metadata: Record<string, string>,
  stripeEnvironment: 'test' | 'live'
) {
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const fundingId = metadata.target_id?.trim() ?? '';
  const accountId = metadata.account_id?.trim() ?? '';
  const userId = metadata.user_id?.trim() ?? '';
  const intentId = eventObject.id?.trim() ?? '';
  const amount = eventObject.amount;

  if (
    eventObject.status !== 'canceled' ||
    eventObject.livemode !== (stripeEnvironment === 'live') ||
    eventObject.currency !== 'usd' ||
    eventObject.amount_received !== 0 ||
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount < 2500 ||
    amount > 50000 ||
    !uuidPattern.test(fundingId) ||
    !uuidPattern.test(accountId) ||
    !uuidPattern.test(userId) ||
    !/^pi_[A-Za-z0-9]+$/.test(intentId) ||
    metadata.target_type !== 'commercial_funding' ||
    metadata.environment !== stripeEnvironment
  ) {
    return jsonResponse(
      400,
      {
        ok: false,
        code: 'INVALID_FUNDING_CANCELLATION_EVIDENCE'
      },
      corsHeaders
    );
  }

  try {
    const response = await fetch(
      `${baseUrl}/rest/v1/rpc/commercial_cancel_funding`,
      {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          p_funding_id: fundingId,
          p_account_id: accountId,
          p_user_id: userId,
          p_payment_intent_id: intentId,
          p_amount_cents: amount,
          p_currency: 'USD',
          p_environment: stripeEnvironment,
        }),
      }
    );

    if (!response.ok) {
      throw new Error('CANCELLATION_RPC_FAILED');
    }

    const result = await response.json();

    if (result !== fundingId) {
      throw new Error('INVALID_CANCELLATION_RESPONSE');
    }

    return jsonResponse(
      200,
      { ok: true, code: 'FUNDING_CANCELED' },
      corsHeaders
    );
  } catch {
    return jsonResponse(
      503,
      {
        ok: false,
        code: 'FUNDING_CANCELLATION_RECONCILIATION_REQUIRED'
      },
      corsHeaders
    );
  }
}
