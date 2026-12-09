// Shared payment checks for create-payment and stripe-webhook.
// This module does not read credentials or call Stripe.

export const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300;
export const CHECKOUT_IDEMPOTENCY_RETRY_HOURS = 23;

export type CheckoutClaimResult =
  | 'not_found'
  | 'forbidden'
  | 'paid'
  | 'not_payable'
  | 'reuse'
  | 'resume'
  | 'create'
  | 'reconcile'
  | 'reconcile_attempt'
  | 'retry';

export type CheckoutClaim = {
  result: CheckoutClaimResult | string;
  order_id?: string | null;
  total_usd?: number | string | null;
  product_name?: string | null;
  idempotency_key?: string | null;
  session_id?: string | null;
  session_url?: string | null;
  session_expires_at?: string | null;
  checkout_attempt?: number | null;
};

export type StripeCheckoutRequest = {
  idempotencyKey: string;
  amountCents: number;
  currency: 'usd';
  productName: string;
  orderId: string;
  userId: string;
  environment: 'test' | 'live';
};

export type StripeCheckoutSession = {
  id: string;
  url: string;
  expiresAt: string;
};

export type StripeSessionSnapshot = {
  id: string;
  status: string;
  paymentStatus: string | null;
  amountTotal: number | null;
  currency: string | null;
  url: string | null;
  expiresAt: string | null;
  paymentIntentId: string | null;
};

export type StripeLookup<T> = { ok: true; value: T } | { ok: false; reason: 'unavailable' };

export type ConfirmPaymentInput = {
  orderId: string;
  userId: string;
  sessionId: string;
  paymentIntentId: string | null;
  amountCents: number;
  currency: string;
};

export type SaveCheckoutInput = {
  orderId: string;
  userId: string;
  idempotencyKey: string;
  sessionId: string;
  sessionUrl: string;
  expiresAt: string;
};

export type SaveCheckoutResult = {
  result: string;
  session_id?: string | null;
  session_url?: string | null;
};

export type CheckoutPreparation =
  | {
      ok: true;
      httpStatus: 200;
      code: 'CHECKOUT_SESSION_CREATED' | 'CHECKOUT_SESSION_REUSED';
      checkoutUrl: string;
      sessionId: string;
    }
  | {
      ok: false;
      httpStatus: number;
      code: string;
      message: string;
    };

export type TopupPaymentDecision = {
  ok: boolean;
  httpStatus: number;
  code: string;
  message?: string;
  confirm: boolean;
  orderId?: string;
  userId?: string;
  sessionId?: string;
  paymentIntentId?: string | null;
  amountCents?: number;
  currency?: string;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseExpectedLivemode(value: string | undefined) {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  return null;
}

export function stripeKeyMatchesExpectedMode(secretKey: string, expectedLivemode: boolean) {
  if (expectedLivemode) {
    return secretKey.startsWith('sk_live_') || secretKey.startsWith('rk_live_');
  }

  return secretKey.startsWith('sk_test_') || secretKey.startsWith('rk_test_');
}

export function usdToCents(value: number | string | null | undefined) {
  if (value == null) {
    return null;
  }

  const text = typeof value === 'number' ? value.toFixed(2) : value.trim();
  const match = /^(\d+)\.(\d{2})$/.exec(text);
  if (!match) {
    return null;
  }

  const cents = Number(match[1]) * 100 + Number(match[2]);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return null;
  }

  return cents;
}

export function buildStripeCheckoutParams(input: {
  successUrl: string;
  cancelUrl: string;
  amountCents: number;
  productName: string;
  orderId: string;
  userId: string;
  environment: 'test' | 'live';
  customerEmail?: string;
}) {
  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('success_url', input.successUrl);
  params.set('cancel_url', input.cancelUrl);
  params.set('client_reference_id', input.orderId);
  params.set('payment_method_types[0]', 'card');
  params.set('line_items[0][quantity]', '1');
  params.set('line_items[0][price_data][currency]', 'usd');
  params.set('line_items[0][price_data][unit_amount]', String(input.amountCents));
  params.set('line_items[0][price_data][product_data][name]', `Boulio top-up: ${input.productName}`);
  params.set('metadata[target_type]', 'topup_order');
  params.set('metadata[target_id]', input.orderId);
  params.set('metadata[user_id]', input.userId);
  params.set('metadata[environment]', input.environment);

  if (input.customerEmail) {
    params.set('customer_email', input.customerEmail);
  }

  return params;
}

export async function prepareTopupCheckout(options: {
  claim: CheckoutClaim;
  userId: string;
  environment: 'test' | 'live';
  createSession: (request: StripeCheckoutRequest) => Promise<StripeCheckoutSession | null>;
  saveSession: (input: SaveCheckoutInput) => Promise<SaveCheckoutResult | null>;
  retrieveSession?: (sessionId: string) => Promise<StripeLookup<StripeSessionSnapshot>>;
  searchSessions?: (orderId: string) => Promise<StripeLookup<StripeSessionSnapshot[]>>;
  expireSession?: (sessionId: string) => Promise<StripeLookup<StripeSessionSnapshot>>;
  confirmPayment?: (input: ConfirmPaymentInput) => Promise<{ result?: string } | null>;
  beginReplacement?: (input: { expectedAttempt: number; expectedSessionId: string | null }) => Promise<CheckoutClaim | null>;
  claimAgain?: () => Promise<CheckoutClaim | null>;
}): Promise<CheckoutPreparation> {
  let claim = options.claim;
  for (let step = 0; step < 4; step += 1) {
    const outcome = await advanceCheckout(claim, options);
    if (outcome.done) {
      return outcome.preparation;
    }
    claim = outcome.claim;
  }

  return unavailable('Checkout could not be reconciled.');
}

export function evaluateTopupCheckoutCompleted(input: {
  paymentStatus?: string | null;
  metadata: Record<string, string>;
  sessionId?: string | null;
  paymentIntentId?: string | null;
  amountTotal?: number | null;
  currency?: string | null;
  expectedCents?: number | null;
  environment: 'test' | 'live';
}): TopupPaymentDecision {
  if (input.metadata.target_type !== 'topup_order') {
    return rejected(200, 'IGNORED', 'Event is not a top-up order payment.');
  }

  const orderId = input.metadata.target_id?.trim() ?? '';
  const userId = input.metadata.user_id?.trim() ?? '';
  const sessionId = input.sessionId?.trim() ?? '';
  if (!UUID_PATTERN.test(orderId) || !UUID_PATTERN.test(userId) || !sessionId) {
    return rejected(200, 'PAYMENT_REJECTED', 'Payment is missing the Boulio order or Checkout session.');
  }

  if (input.metadata.environment !== input.environment) {
    return rejected(200, 'PAYMENT_REJECTED', 'Payment environment does not match this server.');
  }

  if (input.paymentStatus !== 'paid') {
    return rejected(200, 'IGNORED', 'Checkout session is not paid.');
  }

  const currency = input.currency?.trim().toLowerCase() ?? '';
  if (currency !== 'usd') {
    return rejected(200, 'PAYMENT_REJECTED', 'Payment currency does not match the order.');
  }

  if (
    typeof input.amountTotal !== 'number' ||
    !Number.isInteger(input.amountTotal) ||
    input.amountTotal <= 0 ||
    input.amountTotal !== input.expectedCents
  ) {
    return rejected(200, 'PAYMENT_REJECTED', 'Payment amount does not match the order.');
  }

  return {
    ok: true,
    httpStatus: 200,
    code: 'PAYMENT_READY',
    confirm: true,
    orderId,
    userId,
    sessionId,
    paymentIntentId: input.paymentIntentId?.trim() || null,
    amountCents: input.amountTotal,
    currency,
  };
}

export function acknowledgeTopupPayment(confirmed: { result?: string } | null) {
  if (!confirmed?.result) {
    return { ok: false, httpStatus: 500, code: 'PAYMENT_NOT_RECORDED' };
  }

  return confirmationResponse(confirmed.result);
}

export function confirmationResponse(result: string | undefined) {
  switch (result) {
    case 'paid':
      return { ok: true, httpStatus: 200, code: 'ORDER_UPDATED' };
    case 'already_processed':
      return { ok: true, httpStatus: 200, code: 'ALREADY_PROCESSED' };
    case 'amount_mismatch':
    case 'currency_mismatch':
    case 'session_mismatch':
    case 'order_mismatch':
    case 'not_found':
      return { ok: false, httpStatus: 200, code: 'PAYMENT_REJECTED' };
    default:
      return { ok: false, httpStatus: 500, code: 'PAYMENT_NOT_RECORDED' };
  }
}

export async function verifyStripeSignature(
  rawBody: string,
  headerValue: string | null,
  webhookSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<{ ok: true } | { ok: false; code: 'INVALID_SIGNATURE' | 'SIGNATURE_TIMESTAMP_INVALID' }> {
  if (!headerValue) {
    return { ok: false, code: 'INVALID_SIGNATURE' };
  }

  const parts = Object.fromEntries(
    headerValue
      .split(',')
      .map((part) => part.trim().split('=', 2))
      .filter(([key, value]) => key && value)
      .map(([key, value]) => [key, value])
  ) as Record<string, string>;

  const timestampText = parts.t;
  const signatures = headerValue
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('v1='))
    .map((part) => part.slice(3));

  if (!timestampText || !/^\d+$/.test(timestampText)) {
    return { ok: false, code: 'SIGNATURE_TIMESTAMP_INVALID' };
  }

  if (signatures.length === 0) {
    return { ok: false, code: 'INVALID_SIGNATURE' };
  }

  const timestamp = Number(timestampText);
  if (!Number.isSafeInteger(timestamp)) {
    return { ok: false, code: 'SIGNATURE_TIMESTAMP_INVALID' };
  }

  const age = nowSeconds - timestamp;
  if (age > STRIPE_WEBHOOK_TOLERANCE_SECONDS || age < -STRIPE_WEBHOOK_TOLERANCE_SECONDS) {
    return { ok: false, code: 'SIGNATURE_TIMESTAMP_INVALID' };
  }

  const payload = `${timestampText}.${rawBody}`;
  const expected = await computeHmacHex(payload, webhookSecret);
  if (!signatures.some((signature) => timingSafeEqual(signature, expected))) {
    return { ok: false, code: 'INVALID_SIGNATURE' };
  }

  return { ok: true };
}

export async function signStripePayload(rawBody: string, webhookSecret: string, timestamp = Math.floor(Date.now() / 1000)) {
  const payload = `${timestamp}.${rawBody}`;
  const signature = await computeHmacHex(payload, webhookSecret);
  return `t=${timestamp},v1=${signature}`;
}

async function advanceCheckout(
  claim: CheckoutClaim,
  options: Parameters<typeof prepareTopupCheckout>[0]
): Promise<{ done: true; preparation: CheckoutPreparation } | { done: false; claim: CheckoutClaim }> {
  if (claim.result === 'forbidden' || claim.result === 'not_found') {
    return { done: true, preparation: denied() };
  }

  if (claim.result === 'paid') {
    return { done: true, preparation: alreadyPaid() };
  }

  if (claim.result === 'not_payable') {
    return { done: true, preparation: notPayable() };
  }

  if (claim.result === 'reuse') {
    return { done: true, preparation: reuseClaim(claim) };
  }

  if (claim.result === 'retry') {
    if (!options.claimAgain) {
      return { done: true, preparation: unavailable('Checkout could not be reconciled.') };
    }
    const next = await options.claimAgain();
    if (!next) {
      return { done: true, preparation: notRecorded() };
    }
    return { done: false, claim: next };
  }

  if (claim.result === 'reconcile' || claim.result === 'reconcile_attempt') {
    return reconcileCheckout(claim, options);
  }

  if (claim.result === 'create' || claim.result === 'resume') {
    return { done: true, preparation: await createClaimedSession(claim, options) };
  }

  return { done: true, preparation: unavailable('Checkout could not be started.') };
}

async function reconcileCheckout(
  claim: CheckoutClaim,
  options: Parameters<typeof prepareTopupCheckout>[0]
): Promise<{ done: true; preparation: CheckoutPreparation } | { done: false; claim: CheckoutClaim }> {
  if (claim.result === 'reconcile') {
    if (!claim.session_id || !options.retrieveSession) {
      return { done: true, preparation: unavailable('The previous Checkout session could not be checked.') };
    }
    const lookup = await options.retrieveSession(claim.session_id);
    if (!lookup.ok) {
      return { done: true, preparation: unavailable('The previous Checkout session could not be checked.') };
    }
    return resolveSnapshot(claim, lookup.value, options);
  }

  if (!claim.order_id || !options.searchSessions) {
    return { done: true, preparation: unavailable('The previous checkout attempt could not be checked.') };
  }
  const lookup = await options.searchSessions(claim.order_id);
  if (!lookup.ok) {
    return { done: true, preparation: unavailable('The previous checkout attempt could not be checked.') };
  }

  const paid = lookup.value.find((session) => session.status === 'complete' && session.paymentStatus === 'paid');
  if (paid) {
    return resolveSnapshot(claim, paid, options);
  }
  const open = lookup.value.find((session) => session.status === 'open');
  if (open) {
    return resolveSnapshot(claim, open, options);
  }
  if (lookup.value.some((session) => session.status !== 'expired')) {
    return { done: true, preparation: unavailable('The previous checkout attempt is unresolved.') };
  }

  return replaceResolvedCheckout(claim, claim.session_id ?? null, options);
}

async function resolveSnapshot(
  claim: CheckoutClaim,
  snapshot: StripeSessionSnapshot,
  options: Parameters<typeof prepareTopupCheckout>[0]
): Promise<{ done: true; preparation: CheckoutPreparation } | { done: false; claim: CheckoutClaim }> {
  if (snapshot.status === 'complete' && snapshot.paymentStatus === 'paid') {
    return { done: true, preparation: await reconcilePaidSession(claim, snapshot, options) };
  }

  if (snapshot.status === 'open') {
    const url = snapshot.url || claim.session_url;
    if (url && snapshot.id) {
      if (snapshot.expiresAt && claim.idempotency_key && claim.order_id && options.saveSession) {
        await options.saveSession({
          orderId: claim.order_id,
          userId: options.userId,
          idempotencyKey: claim.idempotency_key,
          sessionId: snapshot.id,
          sessionUrl: url,
          expiresAt: snapshot.expiresAt,
        });
      }
      return {
        done: true,
        preparation: {
          ok: true,
          httpStatus: 200,
          code: 'CHECKOUT_SESSION_REUSED',
          checkoutUrl: url,
          sessionId: snapshot.id,
        },
      };
    }

    if (!options.expireSession || !snapshot.id) {
      return { done: true, preparation: unavailable('The open Checkout session could not be reused.') };
    }
    const expired = await options.expireSession(snapshot.id);
    if (!expired.ok || expired.value.status !== 'expired') {
      return { done: true, preparation: unavailable('The open Checkout session could not be expired.') };
    }
    return replaceResolvedCheckout(claim, snapshot.id, options);
  }

  if (snapshot.status === 'expired') {
    return replaceResolvedCheckout(claim, snapshot.id || claim.session_id || null, options);
  }

  return { done: true, preparation: unavailable('The previous Checkout session status is uncertain.') };
}

async function reconcilePaidSession(
  claim: CheckoutClaim,
  snapshot: StripeSessionSnapshot,
  options: Parameters<typeof prepareTopupCheckout>[0]
): Promise<CheckoutPreparation> {
  if (!options.confirmPayment || !claim.order_id) {
    return unavailable('The paid Checkout session could not be recorded.');
  }

  const decision = evaluateTopupCheckoutCompleted({
    paymentStatus: snapshot.paymentStatus,
    metadata: {
      target_type: 'topup_order',
      target_id: claim.order_id,
      user_id: options.userId,
      environment: options.environment,
    },
    sessionId: snapshot.id,
    paymentIntentId: snapshot.paymentIntentId,
    amountTotal: snapshot.amountTotal,
    currency: snapshot.currency,
    expectedCents: usdToCents(claim.total_usd),
    environment: options.environment,
  });
  if (!decision.confirm || !decision.sessionId || decision.amountCents == null || !decision.currency) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'PAYMENT_REJECTED',
      message: 'The previous payment does not match this order.',
    };
  }

  if (claim.session_id !== snapshot.id && claim.idempotency_key && options.saveSession) {
    const saved = await options.saveSession({
      orderId: claim.order_id,
      userId: options.userId,
      idempotencyKey: claim.idempotency_key,
      sessionId: snapshot.id,
      sessionUrl: snapshot.url || claim.session_url || `https://checkout.stripe.com/c/pay/${snapshot.id}`,
      expiresAt: snapshot.expiresAt || new Date().toISOString(),
    });
    if (!saved || (saved.result !== 'saved' && saved.result !== 'reused')) {
      return notRecorded();
    }
  }

  const confirmed = await options.confirmPayment({
    orderId: claim.order_id,
    userId: options.userId,
    sessionId: decision.sessionId,
    paymentIntentId: decision.paymentIntentId ?? null,
    amountCents: decision.amountCents,
    currency: decision.currency,
  });
  const acknowledged = acknowledgeTopupPayment(confirmed);
  if (acknowledged.httpStatus === 500) {
    return notRecorded();
  }
  if (acknowledged.code === 'ORDER_UPDATED' || acknowledged.code === 'ALREADY_PROCESSED') {
    return alreadyPaid();
  }

  return {
    ok: false,
    httpStatus: 409,
    code: 'PAYMENT_REJECTED',
    message: 'The previous payment does not match this order.',
  };
}

async function replaceResolvedCheckout(
  claim: CheckoutClaim,
  expectedSessionId: string | null,
  options: Parameters<typeof prepareTopupCheckout>[0]
): Promise<{ done: true; preparation: CheckoutPreparation } | { done: false; claim: CheckoutClaim }> {
  if (!options.beginReplacement || claim.checkout_attempt == null) {
    return { done: true, preparation: unavailable('The expired Checkout session could not be replaced.') };
  }

  const begun = await options.beginReplacement({
    expectedAttempt: claim.checkout_attempt,
    expectedSessionId,
  });
  if (!begun) {
    return { done: true, preparation: notRecorded() };
  }
  if (begun.result === 'paid') {
    return { done: true, preparation: alreadyPaid() };
  }
  return { done: false, claim: begun };
}

async function createClaimedSession(
  claim: CheckoutClaim,
  options: Parameters<typeof prepareTopupCheckout>[0]
): Promise<CheckoutPreparation> {
  if (!claim.idempotency_key || !claim.order_id || !claim.product_name) {
    return unavailable('Checkout could not be started.');
  }

  const amountCents = usdToCents(claim.total_usd);
  if (amountCents == null) {
    return notPayable();
  }

  const session = await options.createSession({
    idempotencyKey: claim.idempotency_key,
    amountCents,
    currency: 'usd',
    productName: claim.product_name,
    orderId: claim.order_id,
    userId: options.userId,
    environment: options.environment,
  });
  if (!session?.id || !session.url || !session.expiresAt) {
    return {
      ok: false,
      httpStatus: 502,
      code: 'CHECKOUT_CREATE_FAILED',
      message: 'Checkout could not be started. Retry the same order.',
    };
  }

  const saved = await options.saveSession({
    orderId: claim.order_id,
    userId: options.userId,
    idempotencyKey: claim.idempotency_key,
    sessionId: session.id,
    sessionUrl: session.url,
    expiresAt: session.expiresAt,
  });
  if (!saved || (saved.result !== 'saved' && saved.result !== 'reused')) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'CHECKOUT_CONFLICT',
      message: 'Checkout could not be saved for this order.',
    };
  }

  return {
    ok: true,
    httpStatus: 200,
    code: saved.result === 'reused' ? 'CHECKOUT_SESSION_REUSED' : 'CHECKOUT_SESSION_CREATED',
    checkoutUrl: saved.session_url || session.url,
    sessionId: saved.session_id || session.id,
  };
}

function reuseClaim(claim: CheckoutClaim): CheckoutPreparation {
  if (!claim.session_id || !claim.session_url) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'CHECKOUT_SESSION_UNAVAILABLE',
      message: 'The existing checkout session cannot be reused.',
    };
  }

  return {
    ok: true,
    httpStatus: 200,
    code: 'CHECKOUT_SESSION_REUSED',
    checkoutUrl: claim.session_url,
    sessionId: claim.session_id,
  };
}

function denied(): CheckoutPreparation {
  return {
    ok: false,
    httpStatus: 403,
    code: 'ORDER_FORBIDDEN',
    message: 'That order cannot be paid by this account.',
  };
}

function alreadyPaid(): CheckoutPreparation {
  return {
    ok: false,
    httpStatus: 409,
    code: 'ORDER_ALREADY_PAID',
    message: 'This order is already paid.',
  };
}

function notPayable(): CheckoutPreparation {
  return {
    ok: false,
    httpStatus: 409,
    code: 'ORDER_NOT_PAYABLE',
    message: 'This order cannot be paid.',
  };
}

function unavailable(message: string): CheckoutPreparation {
  return {
    ok: false,
    httpStatus: 503,
    code: 'CHECKOUT_UNAVAILABLE',
    message,
  };
}

function notRecorded(): CheckoutPreparation {
  return {
    ok: false,
    httpStatus: 500,
    code: 'PAYMENT_NOT_RECORDED',
    message: 'The payment could not be recorded.',
  };
}

function rejected(httpStatus: number, code: string, message: string): TopupPaymentDecision {
  return { ok: code === 'IGNORED', httpStatus, code, message, confirm: false };
}

async function computeHmacHex(message: string, secret: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(left: string, right: string) {
  if (left.length !== right.length) {
    return false;
  }

  let result = 0;
  for (let index = 0; index < left.length; index += 1) {
    result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }

  return result === 0;
}
