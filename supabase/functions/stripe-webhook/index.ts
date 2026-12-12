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
// applies idempotent status updates. After the first verified paid result,
// and only when BOULIO_AUTO_FULFILLMENT=enabled, it schedules fulfill-topup
// with EdgeRuntime.waitUntil. The HTTP response does not wait for DT One.
// A native top-up payment is marked paid only by payment_intent.succeeded after
// the stored total, amount received, currency, order, owner, and PaymentIntent
// all match. A hosted Checkout session still uses the same confirmation
// function when that session is the order's only payable object.

import {
  isAutoFulfillmentEnabled,
  scheduleAutomaticFulfillment,
  type WaitUntil,
} from '../_shared/autoFulfillment.ts';
import {
  acknowledgeTopupPayment,
  evaluateTopupCheckoutCompleted,
  evaluateTopupPaymentIntentSucceeded,
  parseExpectedLivemode,
  usdToCents,
  verifyStripeSignature,
} from '../_shared/paymentIntegrity.ts';
import {
  centsToUsd,
  expandChargeRefundedLedgerEntries,
  normalizeRefundCurrency,
  validateRefundLedgerCandidate,
  type StripeRefundItem,
} from '../_shared/refundReconciliation.ts';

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

  if (event.type === 'charge.refunded' || event.type === 'refund.updated' || event.type === 'refund.created') {
    return await handleStripeRefundEvent(
      baseUrl,
      serviceRoleKey,
      event.id ?? null,
      event.type,
      eventObject,
      metadata,
      typeof event.created === 'number' ? event.created : null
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
    schedulePaidTopupFulfillment(baseUrl, serviceRoleKey, confirmed, targetType, targetId, order);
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
    schedulePaidTopupFulfillment(baseUrl, serviceRoleKey, confirmed, targetType, targetId, order);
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
  stripeEventCreated: number | null
) {
  if (!eventId) {
    return jsonResponse(400, { ok: false, code: 'INVALID_STRIPE_EVENT' }, corsHeaders);
  }

  if (eventType === 'refund.created' || eventType === 'refund.updated') {
    if (eventObject.status && eventObject.status !== 'succeeded') {
      return jsonResponse(200, { ok: true, code: 'IGNORED', message: 'Refund not succeeded yet.' }, corsHeaders);
    }
  }

  const paymentIntentId =
    normalizePaymentIntentId(eventObject.payment_intent) ??
    normalizePaymentIntentId(eventObject.refunds?.data?.[0]?.payment_intent);
  if (!paymentIntentId) {
    return jsonResponse(200, { ok: true, code: 'IGNORED', message: 'Refund event missing payment intent.' }, corsHeaders);
  }

  const metadataTargetId = metadata.target_id?.trim() ?? '';
  const metadataTargetType = metadata.target_type as PaymentTargetType | undefined;
  const orderLookup =
    metadataTargetType === 'topup_order' && metadataTargetId
      ? await fetchTopUpOrderById(baseUrl, serviceRoleKey, metadataTargetId)
      : await fetchTopUpOrderByPaymentIntent(baseUrl, serviceRoleKey, paymentIntentId);

  if (!orderLookup.ok) {
    return jsonResponse(503, { ok: false, code: 'ORDER_LOOKUP_UNAVAILABLE' }, corsHeaders);
  }

  const order = orderLookup.order;
  const entries = collectRefundLedgerEntries({
    eventId,
    eventType,
    eventObject,
    paymentIntentId,
    stripeEventCreated,
  });

  if (!entries.ok) {
    return jsonResponse(200, { ok: true, code: entries.code, message: entries.message }, corsHeaders);
  }

  if (!order) {
    // Durable queue so an early refund is not lost if payment confirms later.
    for (const entry of entries.entries) {
      const queued = await callRpc<{ result?: string }>(baseUrl, serviceRoleKey, 'queue_pending_topup_stripe_refund', {
        p_stripe_event_id: entry.stripeEventId,
        p_stripe_refund_id: entry.stripeRefundId,
        p_stripe_payment_intent_id: entry.paymentIntentId,
        p_amount_usd: centsToUsd(entry.amountCents),
        p_currency: entry.currency || 'usd',
        p_stripe_event_created: entry.stripeEventCreated,
      });
      if (!queued.ok) {
        return jsonResponse(503, { ok: false, code: 'PENDING_REFUND_QUEUE_FAILED' }, corsHeaders);
      }
    }
    return jsonResponse(503, {
      ok: false,
      code: 'ORDER_NOT_READY',
      message: 'Refund queued until the matching top-up order is available.',
    }, corsHeaders);
  }

  let lastApplied: {
    result?: string;
    refunded_amount_usd?: number;
    payment_status?: string;
    refund_conflict?: string | null;
  } | null = null;

  for (const entry of entries.entries) {
    const basic = validateRefundLedgerCandidate({
      paymentIntentId: entry.paymentIntentId,
      currency: entry.currency,
      amountCents: entry.amountCents,
      stripeRefundId: entry.stripeRefundId,
      orderPaymentIntentId: order.stripe_payment_intent_id,
    });
    if (!basic.ok) {
      return jsonResponse(200, { ok: true, code: basic.code, order_id: order.id }, corsHeaders);
    }

    const applied = await callRpc<{
      result?: string;
      refunded_amount_usd?: number;
      payment_status?: string;
      refund_conflict?: string | null;
    }>(baseUrl, serviceRoleKey, 'apply_topup_stripe_refund', {
      p_order_id: order.id,
      p_stripe_event_id: entry.stripeEventId,
      p_stripe_refund_id: entry.stripeRefundId,
      p_stripe_payment_intent_id: entry.paymentIntentId,
      p_amount_usd: centsToUsd(entry.amountCents),
      p_currency: entry.currency || 'usd',
      p_stripe_event_created: entry.stripeEventCreated,
      p_source: 'stripe_webhook',
      p_actor: null,
    });

    if (!applied.ok) {
      return jsonResponse(503, { ok: false, code: 'REFUND_RPC_UNAVAILABLE', order_id: order.id }, corsHeaders);
    }

    const result = applied.data?.result ?? 'APPLY_FAILED';
    if (result === 'payment_not_confirmed') {
      const queued = await callRpc<{ result?: string }>(baseUrl, serviceRoleKey, 'queue_pending_topup_stripe_refund', {
        p_stripe_event_id: entry.stripeEventId,
        p_stripe_refund_id: entry.stripeRefundId,
        p_stripe_payment_intent_id: entry.paymentIntentId,
        p_amount_usd: centsToUsd(entry.amountCents),
        p_currency: entry.currency || 'usd',
        p_stripe_event_created: entry.stripeEventCreated,
      });
      if (!queued.ok) {
        return jsonResponse(503, { ok: false, code: 'PENDING_REFUND_QUEUE_FAILED', order_id: order.id }, corsHeaders);
      }
      return jsonResponse(503, {
        ok: false,
        code: 'PAYMENT_NOT_CONFIRMED',
        order_id: order.id,
        message: 'Refund queued until payment confirmation; retry later.',
      }, corsHeaders);
    }

    if (result !== 'applied' && result !== 'idempotent_replay') {
      // Permanent validation failures acknowledge; do not claim success for persistence failures.
      return jsonResponse(200, {
        ok: true,
        code: result.toUpperCase(),
        order_id: order.id,
        refunded_amount_usd: applied.data?.refunded_amount_usd,
        payment_status: applied.data?.payment_status,
      }, corsHeaders);
    }

    lastApplied = applied.data;
  }

  return jsonResponse(200, {
    ok: true,
    code: lastApplied?.result === 'idempotent_replay' ? 'IDEMPOTENT_REPLAY' : 'APPLIED',
    order_id: order.id,
    refunded_amount_usd: lastApplied?.refunded_amount_usd,
    payment_status: lastApplied?.payment_status,
    refund_conflict: lastApplied?.refund_conflict ?? null,
  }, corsHeaders);
}

function collectRefundLedgerEntries(input: {
  eventId: string;
  eventType: string;
  eventObject: StripeEventObject;
  paymentIntentId: string;
  stripeEventCreated: number | null;
}):
  | { ok: true; entries: Array<{ stripeEventId: string; stripeRefundId: string; paymentIntentId: string; amountCents: number; currency: string; stripeEventCreated: number | null }> }
  | { ok: false; code: string; message: string } {
  if (input.eventType === 'charge.refunded') {
    const refundItems: StripeRefundItem[] = (input.eventObject.refunds?.data ?? [])
      .map((item) => ({
        id: item.id?.trim() ?? '',
        amountCents: typeof item.amount === 'number' ? item.amount : 0,
        currency: normalizeRefundCurrency(item.currency ?? input.eventObject.currency),
        status: item.status ?? null,
        paymentIntentId: normalizePaymentIntentId(item.payment_intent) ?? input.paymentIntentId,
      }))
      .filter((item) => item.id);

    const expanded = expandChargeRefundedLedgerEntries({
      eventId: input.eventId,
      paymentIntentId: input.paymentIntentId,
      currency: input.eventObject.currency,
      amountRefundedCents:
        typeof input.eventObject.amount_refunded === 'number' ? input.eventObject.amount_refunded : null,
      refunds: refundItems,
      stripeEventCreated: input.stripeEventCreated,
    });
    if (!expanded.ok) {
      return {
        ok: false,
        code: expanded.code,
        message: 'charge.refunded must include the individual successful refund list.',
      };
    }
    return { ok: true, entries: expanded.entries };
  }

  const refundId = input.eventObject.id?.trim() ?? null;
  const amountCents = typeof input.eventObject.amount === 'number' ? input.eventObject.amount : null;
  const currency = normalizeRefundCurrency(input.eventObject.currency) || 'usd';
  if (!refundId || amountCents == null || amountCents <= 0) {
    return { ok: false, code: 'AMOUNT_INVALID', message: 'Refund amount missing.' };
  }

  return {
    ok: true,
    entries: [
      {
        stripeEventId: input.eventId,
        stripeRefundId: refundId,
        paymentIntentId: input.paymentIntentId,
        amountCents,
        currency,
        stripeEventCreated: input.stripeEventCreated,
      },
    ],
  };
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

function schedulePaidTopupFulfillment(
  baseUrl: string,
  serviceRoleKey: string,
  confirmed: { result?: string; payment_status?: string; refunded_amount_usd?: number } | null,
  targetType: PaymentTargetType,
  targetId: string,
  order: TopUpOrderRow | null,
) {
  try {
    // Delayed payment-success must not fulfill after pending refunds drained onto the order.
    if (
      confirmed?.payment_status === 'refunded' ||
      Number(confirmed?.refunded_amount_usd ?? 0) > 0 ||
      Number(order?.refunded_amount_usd ?? 0) > 0 ||
      order?.payment_status === 'refunded'
    ) {
      return;
    }

    const waitUntil = edgeWaitUntil();
    if (!waitUntil) {
      console.error('BOULIO_AUTO_FULFILLMENT dispatch_failed');
      return;
    }
    scheduleAutomaticFulfillment({
      enabled: isAutoFulfillmentEnabled(Deno.env.get('BOULIO_AUTO_FULFILLMENT')),
      confirmationResult: confirmed?.result,
      targetType,
      targetId,
      order: order
        ? {
            payment_status: order.payment_status,
            status: order.status,
            supplier_status: order.supplier_status,
            supplier_reference: order.supplier_reference,
            recipient_phone: order.recipient_phone,
            refunded_amount_usd: order.refunded_amount_usd ?? 0,
          }
        : null,
      baseUrl,
      serviceRoleKey,
      fulfillmentAdminSecret: Deno.env.get('FULFILLMENT_ADMIN_SECRET')?.trim() ?? '',
      waitUntil,
      log: (message) => {
        console.error(message);
      },
    });
  } catch {
    console.error('BOULIO_AUTO_FULFILLMENT dispatch_failed');
  }
}

// v1.79.2 provides EdgeRuntime.waitUntil on the same runtime object this
// router uses for user workers. A missing method leaves the paid order
// unsent so an operator can fulfill it manually.
function edgeWaitUntil(): WaitUntil | null {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: WaitUntil } }).EdgeRuntime;
  if (typeof runtime?.waitUntil !== 'function') {
    return null;
  }
  const waitUntil = runtime.waitUntil.bind(runtime);
  return (task) => {
    waitUntil(task);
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
