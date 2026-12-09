// Supabase Edge Function: create-payment
//
// Stripe Checkout with an explicit test/live environment guard.
// Required environment variables:
// - SUPABASE_URL
// - SUPABASE_SERVICE_ROLE_KEY
// - STRIPE_SECRET_KEY
// - STRIPE_EXPECTED_LIVEMODE
// - CHECKOUT_SUCCESS_URL
// - CHECKOUT_CANCEL_URL
//
// The function reads the stored order/request amount from Supabase and creates
// a Stripe Checkout Session in test mode. It never trusts client-submitted
// amounts and never marks anything paid.
//
// A top-up order gets one payable Checkout session. The session id and the
// server-generated idempotency key are stored on that order.

import {
  buildStripeCheckoutParams,
  parseExpectedLivemode,
  prepareTopupCheckout,
  stripeKeyMatchesExpectedMode,
  type CheckoutClaim,
  type SaveCheckoutResult,
  type StripeCheckoutSession,
  type StripeLookup,
  type StripeSessionSnapshot,
} from '../_shared/paymentIntegrity.ts';

type PaymentTargetType = 'topup_order' | 'data_request';

type CreatePaymentRequest = {
  target_type?: PaymentTargetType;
  target_id?: string;
};

type SupabaseUser = {
  id: string;
  email?: string | null;
};

type DataRequestRow = {
  id: string;
  request_code: string;
  requester_user_id: string | null;
  public_status: string;
  internal_status: string;
  payment_status: string;
  fulfillment_status: string;
  total_usd: number | string;
  carrier: string;
  product_name: string;
  bundle_label: string | null;
  recipient_phone: string;
};

const PLACEHOLDER_RESPONSE = {
  ok: false,
  code: 'PAYMENT_NOT_ENABLED',
  message: 'Online payment will be connected soon.',
} as const;

const SUCCESS_FALLBACK_URL = 'http://localhost:8087/';
const CANCEL_FALLBACK_URL = 'http://localhost:8087/';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return jsonResponse(200, { ok: true }, corsHeaders);
  }

  if (req.method !== 'POST') {
    return jsonResponse(405, PLACEHOLDER_RESPONSE, corsHeaders);
  }

  const baseUrl = Deno.env.get('SUPABASE_URL')?.trim();
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  const stripeSecretKey = Deno.env.get('STRIPE_SECRET_KEY')?.trim();
  const expectedLivemode = parseExpectedLivemode(Deno.env.get('STRIPE_EXPECTED_LIVEMODE'));
  const successUrl = Deno.env.get('CHECKOUT_SUCCESS_URL')?.trim() || SUCCESS_FALLBACK_URL;
  const cancelUrl = Deno.env.get('CHECKOUT_CANCEL_URL')?.trim() || CANCEL_FALLBACK_URL;

  if (
    !baseUrl ||
    !serviceRoleKey ||
    !stripeSecretKey ||
    expectedLivemode === null ||
    !stripeKeyMatchesExpectedMode(stripeSecretKey, expectedLivemode)
  ) {
    return jsonResponse(200, PLACEHOLDER_RESPONSE, corsHeaders);
  }

  const stripeEnvironment = expectedLivemode ? 'live' : 'test';

  const body = (await req.json().catch(() => null)) as CreatePaymentRequest | null;
  const targetType = body?.target_type;
  const targetId = body?.target_id?.trim();

  if (!targetType || !targetId) {
    return jsonResponse(200, PLACEHOLDER_RESPONSE, corsHeaders);
  }

  const accessToken = getBearerToken(req.headers.get('authorization'));
  const authUser = accessToken ? await fetchAuthenticatedUser(baseUrl, serviceRoleKey, accessToken) : null;

  if (targetType === 'topup_order') {
    if (!authUser) {
      return jsonResponse(401, { ok: false, code: 'UNAUTHENTICATED', message: 'Sign in is required to pay this order.' }, corsHeaders);
    }

    const claim = await callRpc<CheckoutClaim>(baseUrl, serviceRoleKey, 'claim_topup_checkout', {
      p_order_id: targetId,
      p_user_id: authUser.id,
    });
    if (!claim) {
      return jsonResponse(503, { ok: false, code: 'CHECKOUT_UNAVAILABLE', message: 'Checkout could not be started.' }, corsHeaders);
    }

    const preparation = await prepareTopupCheckout({
      claim,
      userId: authUser.id,
      environment: stripeEnvironment,
      createSession: (request) =>
        createTopupCheckoutSession({
          stripeSecretKey,
          successUrl,
          cancelUrl,
          request,
          customerEmail: authUser.email ?? undefined,
        }),
      saveSession: (input) =>
        callRpc<SaveCheckoutResult>(baseUrl, serviceRoleKey, 'save_topup_checkout_session', {
          p_order_id: input.orderId,
          p_user_id: input.userId,
          p_idempotency_key: input.idempotencyKey,
          p_session_id: input.sessionId,
          p_session_url: input.sessionUrl,
          p_expires_at: input.expiresAt,
        }),
      retrieveSession: (sessionId) => retrieveStripeCheckoutSession(stripeSecretKey, sessionId),
      searchSessions: (orderId) => searchStripeCheckoutSessions(stripeSecretKey, orderId),
      expireSession: (sessionId) => expireStripeCheckoutSession(stripeSecretKey, sessionId),
      confirmPayment: (input) =>
        callRpc(baseUrl, serviceRoleKey, 'confirm_topup_payment', {
          p_order_id: input.orderId,
          p_user_id: input.userId,
          p_session_id: input.sessionId,
          p_payment_intent_id: input.paymentIntentId,
          p_amount_cents: input.amountCents,
          p_currency: input.currency,
        }),
      beginReplacement: (input) =>
        callRpc<CheckoutClaim>(baseUrl, serviceRoleKey, 'begin_topup_checkout_replacement', {
          p_order_id: targetId,
          p_user_id: authUser.id,
          p_expected_attempt: input.expectedAttempt,
          p_expected_session_id: input.expectedSessionId,
        }),
      claimAgain: () =>
        callRpc<CheckoutClaim>(baseUrl, serviceRoleKey, 'claim_topup_checkout', {
          p_order_id: targetId,
          p_user_id: authUser.id,
        }),
    });

    return jsonResponse(
      preparation.httpStatus,
      preparation.ok
        ? {
            ok: true,
            code: preparation.code,
            message:
              preparation.code === 'CHECKOUT_SESSION_REUSED'
                ? 'Existing checkout session reused.'
                : `${stripeEnvironment === 'live' ? 'Live' : 'Test'} checkout session created.`,
            checkout_url: preparation.checkoutUrl,
            session_id: preparation.sessionId,
          }
        : {
            ok: false,
            code: preparation.code,
            message: preparation.message,
          },
      corsHeaders
    );
  }

  const requestRow = await fetchDataRequestByIdOrCode(baseUrl, serviceRoleKey, targetId);
  if (!requestRow || !isEligibleDataRequest(requestRow)) {
    return jsonResponse(200, PLACEHOLDER_RESPONSE, corsHeaders);
  }

  const totalUsd = parseMoney(requestRow.total_usd);
  if (!Number.isFinite(totalUsd) || totalUsd <= 0) {
    return jsonResponse(200, PLACEHOLDER_RESPONSE, corsHeaders);
  }

  const stripeSession = await createStripeCheckoutSession({
    stripeSecretKey,
    successUrl,
    cancelUrl,
    amountUsd: totalUsd,
    productName: requestRow.bundle_label ?? requestRow.product_name,
    targetType,
    targetId,
    metadata: {
      target_type: targetType,
      target_id: targetId,
      request_code: requestRow.request_code,
      environment: stripeEnvironment,
    },
  });

  if (!stripeSession) {
    return jsonResponse(200, PLACEHOLDER_RESPONSE, corsHeaders);
  }

  return jsonResponse(
    200,
    {
      ok: true,
      code: 'CHECKOUT_SESSION_CREATED',
      message: 'Test checkout session created.',
      checkout_url: stripeSession.url,
      session_id: stripeSession.id,
    },
    corsHeaders
  );
});

function getBearerToken(headerValue: string | null) {
  if (!headerValue) {
    return null;
  }

  const match = headerValue.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

async function fetchAuthenticatedUser(baseUrl: string, serviceRoleKey: string, accessToken: string) {
  const response = await fetch(`${baseUrl}/auth/v1/user`, {
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    return null;
  }

  const data = (await response.json().catch(() => null)) as SupabaseUser | null;
  return data?.id ? data : null;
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
    `${baseUrl}/rest/v1/data_requests?${filter}&select=id,request_code,requester_user_id,public_status,internal_status,payment_status,fulfillment_status,total_usd,carrier,product_name,bundle_label,recipient_phone&limit=1`,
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

function isEligibleDataRequest(requestRow: DataRequestRow) {
  return (
    (requestRow.public_status === 'open' || requestRow.internal_status === 'payment_pending') &&
    requestRow.payment_status !== 'paid' &&
    requestRow.public_status !== 'expired' &&
    requestRow.public_status !== 'cancelled' &&
    requestRow.internal_status !== 'completed'
  );
}

async function retrieveStripeCheckoutSession(stripeSecretKey: string, sessionId: string): Promise<StripeLookup<StripeSessionSnapshot>> {
  return readStripeLookup(
    await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${stripeSecretKey}` },
    })
  );
}

async function searchStripeCheckoutSessions(stripeSecretKey: string, orderId: string): Promise<StripeLookup<StripeSessionSnapshot[]>> {
  const query = `client_reference_id:'${orderId}'`;
  const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/search?query=${encodeURIComponent(query)}`, {
    headers: { Authorization: `Bearer ${stripeSecretKey}` },
  });
  if (!response.ok) {
    return { ok: false, reason: 'unavailable' };
  }
  const body = (await response.json().catch(() => null)) as { data?: unknown[] } | null;
  if (!body || !Array.isArray(body.data)) {
    return { ok: false, reason: 'unavailable' };
  }
  const sessions = body.data.map(readStripeSession).filter((session): session is StripeSessionSnapshot => session !== null);
  if (sessions.length !== body.data.length) {
    return { ok: false, reason: 'unavailable' };
  }
  return { ok: true, value: sessions };
}

async function expireStripeCheckoutSession(stripeSecretKey: string, sessionId: string): Promise<StripeLookup<StripeSessionSnapshot>> {
  return readStripeLookup(
    await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${stripeSecretKey}` },
    })
  );
}

async function readStripeLookup(response: Response): Promise<StripeLookup<StripeSessionSnapshot>> {
  if (!response.ok) {
    return { ok: false, reason: 'unavailable' };
  }
  const session = readStripeSession(await response.json().catch(() => null));
  if (!session) {
    return { ok: false, reason: 'unavailable' };
  }
  return { ok: true, value: session };
}

function readStripeSession(value: unknown): StripeSessionSnapshot | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.status !== 'string') {
    return null;
  }
  const paymentIntent = record.payment_intent;
  const paymentIntentId =
    typeof paymentIntent === 'string'
      ? paymentIntent
      : paymentIntent && typeof paymentIntent === 'object' && typeof (paymentIntent as { id?: unknown }).id === 'string'
        ? (paymentIntent as { id: string }).id
        : null;

  return {
    id: record.id,
    status: record.status,
    paymentStatus: typeof record.payment_status === 'string' ? record.payment_status : null,
    amountTotal: typeof record.amount_total === 'number' ? record.amount_total : null,
    currency: typeof record.currency === 'string' ? record.currency : null,
    url: typeof record.url === 'string' ? record.url : null,
    expiresAt: typeof record.expires_at === 'number' ? new Date(record.expires_at * 1000).toISOString() : null,
    paymentIntentId,
  };
}

async function createTopupCheckoutSession({
  stripeSecretKey,
  successUrl,
  cancelUrl,
  request,
  customerEmail,
}: {
  stripeSecretKey: string;
  successUrl: string;
  cancelUrl: string;
  request: {
    idempotencyKey: string;
    amountCents: number;
    productName: string;
    orderId: string;
    userId: string;
    environment: 'test' | 'live';
  };
  customerEmail?: string;
}): Promise<StripeCheckoutSession | null> {
  const params = buildStripeCheckoutParams({
    successUrl,
    cancelUrl,
    amountCents: request.amountCents,
    productName: request.productName,
    orderId: request.orderId,
    userId: request.userId,
    environment: request.environment,
    customerEmail,
  });

  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stripeSecretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': request.idempotencyKey,
    },
    body: params.toString(),
  });

  if (!response.ok) {
    return null;
  }

  const session = (await response.json().catch(() => null)) as { id?: string; url?: string; expires_at?: number } | null;
  if (!session?.id || !session.url || typeof session.expires_at !== 'number') {
    return null;
  }

  return {
    id: session.id,
    url: session.url,
    expiresAt: new Date(session.expires_at * 1000).toISOString(),
  };
}

async function createStripeCheckoutSession({
  stripeSecretKey,
  successUrl,
  cancelUrl,
  amountUsd,
  productName,
  targetType,
  targetId,
  metadata,
  customerEmail,
}: {
  stripeSecretKey: string;
  successUrl: string;
  cancelUrl: string;
  amountUsd: number;
  productName: string;
  targetType: PaymentTargetType;
  targetId: string;
  metadata: Record<string, string>;
  customerEmail?: string;
}) {
  const amountCents = Math.round(amountUsd * 100);
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return null;
  }

  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('success_url', successUrl);
  params.set('cancel_url', cancelUrl);
  params.set('client_reference_id', targetId);
  params.set('payment_method_types[0]', 'card');
  params.set('line_items[0][quantity]', '1');
  params.set('line_items[0][price_data][currency]', 'usd');
  params.set('line_items[0][price_data][unit_amount]', String(amountCents));
  params.set('line_items[0][price_data][product_data][name]', buildProductName(targetType, productName));

  if (customerEmail) {
    params.set('customer_email', customerEmail);
  }

  Object.entries(metadata).forEach(([key, value]) => {
    params.set(`metadata[${key}]`, value);
  });

  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stripeSecretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });

  if (!response.ok) {
    return null;
  }

  const session = (await response.json().catch(() => null)) as { id?: string; url?: string } | null;
  if (!session?.id || !session.url) {
    return null;
  }

  return session;
}

function buildProductName(targetType: PaymentTargetType, productName: string) {
  return targetType === 'topup_order' ? `Boulio top-up: ${productName}` : `Boulio data request: ${productName}`;
}

function parseMoney(value: number | string) {
  return typeof value === 'number' ? value : Number(value);
}

async function callRpc<T>(baseUrl: string, serviceRoleKey: string, name: string, args: Record<string, unknown>) {
  const response = await fetch(`${baseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: buildServiceHeaders(serviceRoleKey),
    body: JSON.stringify(args),
  });

  if (!response.ok) {
    return null;
  }

  return (await response.json().catch(() => null)) as T | null;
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
      'Content-Type': 'application/json',
    },
  });
}
