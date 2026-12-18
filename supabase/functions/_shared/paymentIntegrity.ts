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
  payment_intent_id?: string | null;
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
  livemode: boolean | null;
  metadata: Record<string, string>;
};

export type StripeLookup<T> = { ok: true; value: T } | { ok: false; reason: 'unavailable' };

export type ConfirmPaymentInput = {
  orderId: string;
  userId: string;
  sessionId: string | null;
  paymentIntentId: string | null;
  amountCents: number;
  currency: string;
};

export type PaymentIntentSnapshot = {
  id: string;
  status: string;
  amount: number | null;
  amountReceived: number | null;
  currency: string | null;
  clientSecret: string | null;
  livemode: boolean | null;
  metadata: Record<string, string>;
};

export type PaymentPreparation =
  | {
      ok: true;
      httpStatus: 200;
      code: 'PAYMENT_INTENT_CREATED' | 'PAYMENT_INTENT_REUSED';
      paymentIntentId: string;
      clientSecret: string;
    }
  | {
      ok: false;
      httpStatus: number;
      code: string;
      message: string;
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

export function buildStripePaymentIntentParams(input: {
  amountCents: number;
  orderId: string;
  userId: string;
  environment: 'test' | 'live';
}) {
  const params = new URLSearchParams();
  params.set('amount', String(input.amountCents));
  params.set('currency', 'usd');
  params.set('capture_method', 'automatic');
  params.set('payment_method_types[0]', 'card');
  params.set('metadata[target_type]', 'topup_order');
  params.set('metadata[target_id]', input.orderId);
  params.set('metadata[user_id]', input.userId);
  params.set('metadata[environment]', input.environment);
  return params;
}

const REUSABLE_INTENT_STATUSES = new Set(['requires_payment_method', 'requires_confirmation', 'requires_action']);

export async function prepareTopupPayment(options: {
  claim: CheckoutClaim;
  userId: string;
  environment: 'test' | 'live';
  createPaymentIntent: (request: StripeCheckoutRequest) => Promise<PaymentIntentSnapshot | null>;
  savePaymentIntent: (input: {
    orderId: string;
    userId: string;
    idempotencyKey: string;
    paymentIntentId: string;
  }) => Promise<{ result?: string; payment_intent_id?: string | null } | null>;
  retrievePaymentIntent?: (paymentIntentId: string) => Promise<StripeLookup<PaymentIntentSnapshot>>;
  cancelPaymentIntent?: (paymentIntentId: string) => Promise<StripeLookup<PaymentIntentSnapshot>>;
  retrieveSession?: (sessionId: string) => Promise<StripeLookup<StripeSessionSnapshot>>;
  confirmPayment?: (input: ConfirmPaymentInput) => Promise<{ result?: string } | null>;
  beginReplacement?: (input: {
    expectedAttempt: number;
    expectedPaymentIntentId: string | null;
    expectedSessionId: string | null;
  }) => Promise<CheckoutClaim | null>;
  claimAgain?: () => Promise<CheckoutClaim | null>;
}): Promise<PaymentPreparation> {
  let claim = options.claim;
  for (let step = 0; step < 4; step += 1) {
    const outcome = await advancePayment(claim, options);
    if (outcome.done) {
      return outcome.preparation;
    }
    claim = outcome.claim;
  }

  return paymentUnavailable('The payment could not be reconciled.');
}

export function evaluateTopupPaymentIntentSucceeded(input: {
  status?: string | null;
  metadata: Record<string, string>;
  paymentIntentId?: string | null;
  amount?: number | null;
  amountReceived?: number | null;
  currency?: string | null;
  expectedCents?: number | null;
  environment: 'test' | 'live';
}): TopupPaymentDecision {
  if (input.metadata.target_type !== 'topup_order') {
    return rejected(200, 'IGNORED', 'Event is not a top-up order payment.');
  }

  const orderId = input.metadata.target_id?.trim() ?? '';
  const userId = input.metadata.user_id?.trim() ?? '';
  const paymentIntentId = input.paymentIntentId?.trim() ?? '';
  if (!UUID_PATTERN.test(orderId) || !UUID_PATTERN.test(userId) || !paymentIntentId) {
    return rejected(200, 'PAYMENT_REJECTED', 'Payment is missing the Boulio order or PaymentIntent.');
  }

  if (input.metadata.environment !== input.environment) {
    return rejected(200, 'PAYMENT_REJECTED', 'Payment environment does not match this server.');
  }

  if (input.status !== 'succeeded') {
    return rejected(200, 'IGNORED', 'PaymentIntent has not succeeded.');
  }

  const currency = input.currency?.trim().toLowerCase() ?? '';
  if (currency !== 'usd') {
    return rejected(200, 'PAYMENT_REJECTED', 'Payment currency does not match the order.');
  }

  if (
    !matchingCents(input.amount ?? null, input.expectedCents ?? null) ||
    !matchingCents(input.amountReceived ?? null, input.expectedCents ?? null)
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
    paymentIntentId,
    amountCents: input.amountReceived ?? undefined,
    currency,
  };
}

async function advancePayment(
  claim: CheckoutClaim,
  options: Parameters<typeof prepareTopupPayment>[0]
): Promise<{ done: true; preparation: PaymentPreparation } | { done: false; claim: CheckoutClaim }> {
  if (claim.result === 'forbidden' || claim.result === 'not_found') {
    return { done: true, preparation: paymentDenied() };
  }
  if (claim.result === 'paid') {
    return { done: true, preparation: paymentAlreadyPaid() };
  }
  if (claim.result === 'not_payable') {
    return { done: true, preparation: paymentNotPayable() };
  }
  if (claim.result === 'retry') {
    if (!options.claimAgain) {
      return { done: true, preparation: paymentUnavailable('The payment could not be reconciled.') };
    }
    const next = await options.claimAgain();
    if (!next) {
      return { done: true, preparation: paymentNotRecorded() };
    }
    return { done: false, claim: next };
  }
  if (claim.result === 'reconcile_attempt') {
    return {
      done: true,
      preparation: paymentUnavailable('The previous payment attempt must be reconciled before another payment can start.'),
    };
  }
  if (claim.result === 'reconcile_intent') {
    return reconcileIntent(claim, options);
  }
  if (claim.result === 'reconcile_checkout' || (claim.result === 'reconcile' && claim.session_id)) {
    return reconcileHostedCheckout(claim, options);
  }
  if (claim.result === 'create' || claim.result === 'resume') {
    return { done: true, preparation: await createClaimedIntent(claim, options) };
  }
  return { done: true, preparation: paymentUnavailable('The payment could not be started.') };
}

async function reconcileIntent(
  claim: CheckoutClaim,
  options: Parameters<typeof prepareTopupPayment>[0]
): Promise<{ done: true; preparation: PaymentPreparation } | { done: false; claim: CheckoutClaim }> {
  if (!claim.payment_intent_id || !options.retrievePaymentIntent) {
    return { done: true, preparation: paymentUnavailable('The previous payment could not be checked.') };
  }
  const lookup = await options.retrievePaymentIntent(claim.payment_intent_id);
  if (!lookup.ok) {
    return { done: true, preparation: paymentUnavailable('The previous payment could not be checked.') };
  }
  const intent = lookup.value;
  if (!retrievedPaymentMatches(intent, claim.payment_intent_id, claim, options)) {
    return { done: true, preparation: paymentIdentityRejected() };
  }
  if (intent.status === 'succeeded') {
    return { done: true, preparation: await reconcileSucceededIntent(claim, intent, options) };
  }
  if (intent.status === 'processing') {
    return { done: true, preparation: paymentUnavailable('The previous payment is still processing.') };
  }
  if (intent.status === 'canceled') {
    return replaceResolvedPayment(claim, intent.id, claim.session_id ?? null, options);
  }
  if (REUSABLE_INTENT_STATUSES.has(intent.status)) {
    if (!intent.clientSecret) {
      return { done: true, preparation: paymentUnavailable('The existing payment cannot be reused.') };
    }
    return {
      done: true,
      preparation: {
        ok: true,
        httpStatus: 200,
        code: 'PAYMENT_INTENT_REUSED',
        paymentIntentId: intent.id,
        clientSecret: intent.clientSecret,
      },
    };
  }
  return { done: true, preparation: paymentUnavailable('The previous payment status is uncertain.') };
}

async function reconcileHostedCheckout(
  claim: CheckoutClaim,
  options: Parameters<typeof prepareTopupPayment>[0]
): Promise<{ done: true; preparation: PaymentPreparation } | { done: false; claim: CheckoutClaim }> {
  if (!claim.session_id || !options.retrieveSession) {
    return { done: true, preparation: paymentUnavailable('The hosted checkout could not be checked.') };
  }
  const lookup = await options.retrieveSession(claim.session_id);
  if (!lookup.ok) {
    return { done: true, preparation: paymentUnavailable('The hosted checkout could not be checked.') };
  }
  const session = lookup.value;
  if (!retrievedSessionMatches(session, claim.session_id, claim, options)) {
    return { done: true, preparation: paymentIdentityRejected() };
  }
  if (session.status === 'complete' && session.paymentStatus === 'paid') {
    return { done: true, preparation: await reconcilePaidSession(claim, session, options) };
  }
  if (session.status === 'expired') {
    return replaceResolvedPayment(claim, null, session.id, options);
  }
  if (session.status === 'open' || session.status === 'complete') {
    return {
      done: true,
      preparation: {
        ok: false,
        httpStatus: 409,
        code: 'PAYMENT_CHANNEL_BLOCKED',
        message: 'The previous checkout can still succeed or its outcome is unresolved.',
      },
    };
  }
  return { done: true, preparation: paymentUnavailable('The hosted checkout status is uncertain.') };
}

async function reconcileSucceededIntent(
  claim: CheckoutClaim,
  intent: PaymentIntentSnapshot,
  options: Parameters<typeof prepareTopupPayment>[0]
): Promise<PaymentPreparation> {
  if (!options.confirmPayment || !claim.order_id) {
    return paymentUnavailable('The succeeded payment could not be recorded.');
  }
  const decision = evaluateTopupPaymentIntentSucceeded({
    status: intent.status,
    metadata: intent.metadata,
    paymentIntentId: intent.id,
    amount: intent.amount,
    amountReceived: intent.amountReceived,
    currency: intent.currency,
    expectedCents: usdToCents(claim.total_usd),
    environment: options.environment,
  });
  if (!decision.confirm || !decision.paymentIntentId || decision.amountCents == null || !decision.currency) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'PAYMENT_REJECTED',
      message: 'The previous payment does not match this order.',
    };
  }
  const confirmed = await options.confirmPayment({
    orderId: claim.order_id,
    userId: options.userId,
    sessionId: claim.session_id ?? null,
    paymentIntentId: decision.paymentIntentId,
    amountCents: decision.amountCents,
    currency: decision.currency,
  });
  return acknowledgedPreparation(confirmed);
}

async function reconcilePaidSession(
  claim: CheckoutClaim,
  session: StripeSessionSnapshot,
  options: Parameters<typeof prepareTopupPayment>[0]
): Promise<PaymentPreparation> {
  if (!options.confirmPayment || !claim.order_id) {
    return paymentUnavailable('The paid Checkout session could not be recorded.');
  }
  const decision = evaluateTopupCheckoutCompleted({
    paymentStatus: session.paymentStatus,
    metadata: session.metadata,
    sessionId: session.id,
    paymentIntentId: session.paymentIntentId,
    amountTotal: session.amountTotal,
    currency: session.currency,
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
  const confirmed = await options.confirmPayment({
    orderId: claim.order_id,
    userId: options.userId,
    sessionId: decision.sessionId,
    paymentIntentId: decision.paymentIntentId ?? null,
    amountCents: decision.amountCents,
    currency: decision.currency,
  });
  return acknowledgedPreparation(confirmed);
}

async function replaceResolvedPayment(
  claim: CheckoutClaim,
  expectedPaymentIntentId: string | null,
  expectedSessionId: string | null,
  options: Parameters<typeof prepareTopupPayment>[0]
): Promise<{ done: true; preparation: PaymentPreparation } | { done: false; claim: CheckoutClaim }> {
  if (!options.beginReplacement || claim.checkout_attempt == null) {
    return { done: true, preparation: paymentUnavailable('The previous payment could not be replaced.') };
  }
  const begun = await options.beginReplacement({
    expectedAttempt: claim.checkout_attempt,
    expectedPaymentIntentId,
    expectedSessionId,
  });
  if (!begun) {
    return { done: true, preparation: paymentNotRecorded() };
  }
  if (begun.result === 'paid') {
    return { done: true, preparation: paymentAlreadyPaid() };
  }
  return { done: false, claim: begun };
}

async function createClaimedIntent(
  claim: CheckoutClaim,
  options: Parameters<typeof prepareTopupPayment>[0]
): Promise<PaymentPreparation> {
  if (!claim.idempotency_key || !claim.order_id || !claim.product_name) {
    return paymentUnavailable('The payment could not be started.');
  }
  const amountCents = usdToCents(claim.total_usd);
  if (amountCents == null) {
    return paymentNotPayable();
  }
  const intent = await options.createPaymentIntent({
    idempotencyKey: claim.idempotency_key,
    amountCents,
    currency: 'usd',
    productName: claim.product_name,
    orderId: claim.order_id,
    userId: options.userId,
    environment: options.environment,
  });
  if (!intent?.id || !intent.clientSecret) {
    return {
      ok: false,
      httpStatus: 502,
      code: 'PAYMENT_CREATE_FAILED',
      message: 'The payment could not be started. Retry the same order.',
    };
  }
  if (!retrievedPaymentMatches(intent, intent.id, claim, options)) {
    return paymentIdentityRejected();
  }
  const saved = await options.savePaymentIntent({
    orderId: claim.order_id,
    userId: options.userId,
    idempotencyKey: claim.idempotency_key,
    paymentIntentId: intent.id,
  });
  if (!saved || (saved.result !== 'saved' && saved.result !== 'reused')) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'PAYMENT_CONFLICT',
      message: 'The payment could not be saved for this order.',
    };
  }
  return {
    ok: true,
    httpStatus: 200,
    code: 'PAYMENT_INTENT_CREATED',
    paymentIntentId: saved.payment_intent_id || intent.id,
    clientSecret: intent.clientSecret,
  };
}

function acknowledgedPreparation(confirmed: { result?: string } | null): PaymentPreparation {
  const acknowledged = acknowledgeTopupPayment(confirmed);
  if (acknowledged.httpStatus === 500) {
    return paymentNotRecorded();
  }
  if (acknowledged.code === 'ORDER_UPDATED' || acknowledged.code === 'ALREADY_PROCESSED') {
    return paymentAlreadyPaid();
  }
  return {
    ok: false,
    httpStatus: 409,
    code: 'PAYMENT_REJECTED',
    message: 'The previous payment does not match this order.',
  };
}

function retrievedPaymentMatches(
  intent: PaymentIntentSnapshot,
  storedId: string | null | undefined,
  claim: CheckoutClaim,
  options: { userId: string; environment: 'test' | 'live' }
) {
  return retrievedObjectMatches({
    id: intent.id,
    storedId,
    metadata: intent.metadata,
    livemode: intent.livemode,
    amount: intent.amount,
    currency: intent.currency,
    claim,
    userId: options.userId,
    environment: options.environment,
  });
}

function retrievedSessionMatches(
  session: StripeSessionSnapshot,
  storedId: string | null | undefined,
  claim: CheckoutClaim,
  options: { userId: string; environment: 'test' | 'live' }
) {
  return retrievedObjectMatches({
    id: session.id,
    storedId,
    metadata: session.metadata,
    livemode: session.livemode,
    amount: session.amountTotal,
    currency: session.currency,
    claim,
    userId: options.userId,
    environment: options.environment,
  });
}

function retrievedObjectMatches(input: {
  id: string;
  storedId: string | null | undefined;
  metadata: Record<string, string> | null | undefined;
  livemode: boolean | null;
  amount: number | null;
  currency: string | null;
  claim: CheckoutClaim;
  userId: string;
  environment: 'test' | 'live';
}) {
  if (!input.storedId || input.id !== input.storedId) {
    return false;
  }
  const metadata = input.metadata ?? {};
  if (metadata.target_type !== 'topup_order' || metadata.target_id !== input.claim.order_id || metadata.user_id !== input.userId) {
    return false;
  }
  if (metadata.environment !== input.environment || input.livemode !== (input.environment === 'live')) {
    return false;
  }
  return matchingCents(input.amount, usdToCents(input.claim.total_usd)) && input.currency?.trim().toLowerCase() === 'usd';
}

function paymentIdentityRejected(): PaymentPreparation {
  return {
    ok: false,
    httpStatus: 409,
    code: 'PAYMENT_REJECTED',
    message: 'The retrieved payment does not match this order.',
  };
}

function matchingCents(amount: number | null | undefined, expected: number | null) {
  return typeof amount === 'number' && Number.isInteger(amount) && amount > 0 && amount === expected;
}

function paymentDenied(): PaymentPreparation {
  return {
    ok: false,
    httpStatus: 403,
    code: 'ORDER_FORBIDDEN',
    message: 'That order cannot be paid by this account.',
  };
}

function paymentAlreadyPaid(): PaymentPreparation {
  return {
    ok: false,
    httpStatus: 409,
    code: 'ORDER_ALREADY_PAID',
    message: 'This order is already paid.',
  };
}

function paymentNotPayable(): PaymentPreparation {
  return {
    ok: false,
    httpStatus: 409,
    code: 'ORDER_NOT_PAYABLE',
    message: 'This order cannot be paid.',
  };
}

function paymentUnavailable(message: string): PaymentPreparation {
  return {
    ok: false,
    httpStatus: 503,
    code: 'PAYMENT_UNAVAILABLE',
    message,
  };
}

function paymentNotRecorded(): PaymentPreparation {
  return {
    ok: false,
    httpStatus: 500,
    code: 'PAYMENT_NOT_RECORDED',
    message: 'The payment could not be recorded.',
  };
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
    case 'intent_mismatch':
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
