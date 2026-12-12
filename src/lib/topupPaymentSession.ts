import type { TopUpOrderRecord } from '@/lib/topupOrders';

export type PaymentPlatform = 'ios' | 'android' | 'web' | 'macos' | 'windows';

export type PaymentAttemptPhase =
  | 'preparing'
  | 'unavailable'
  | 'web_unavailable'
  | 'canceled'
  | 'unsuccessful'
  | 'processing'
  | 'confirmed';

export type SheetError = { code: string; message: string } | null;

export type NativePaymentSheetClient = {
  initPaymentSheet: (clientSecret: string) => Promise<SheetError>;
  presentPaymentSheet: () => Promise<SheetError>;
};

export type TopUpPaymentRequest = {
  status: 'payment_intent_ready' | 'already_paid' | 'unavailable' | 'error';
  clientSecret?: string | null;
};

export type TopUpReviewRow = {
  label: string;
  value: string;
  prominent?: boolean;
  strong?: boolean;
};

export type TopUpPaymentSessionResult = {
  phase: PaymentAttemptPhase;
  order: TopUpOrderRecord | null;
  createdOrder: boolean;
  requestedPayment: boolean;
  initializedSheet: boolean;
  presentedSheet: boolean;
  markedPaidLocally: false;
  delivered: boolean;
  failureMessage?: string | null;
};

export type PaymentAttemptLock = { current: boolean };

const SENSITIVE_PATTERN = /(sk_live_|sk_test_|rk_live_|rk_test_|pi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+|client_secret)/gi;
const PUBLISHABLE_KEY_PATTERN = /^pk_(test|live)_[^\s]+$/;
const SAFE_CODE_PATTERN = /^[A-Za-z0-9_]{1,64}$/;

declare const __DEV__: boolean | undefined;

export type PublishableKeyClass = 'live' | 'test' | 'missing' | 'invalid';

export function classifyPublishableKey(publishableKey: string): PublishableKeyClass {
  const key = publishableKey.trim();
  if (!key) {
    return 'missing';
  }
  if (!PUBLISHABLE_KEY_PATTERN.test(key)) {
    return 'invalid';
  }
  return key.startsWith('pk_live_') ? 'live' : 'test';
}

export function sanitizePaymentCode(value: unknown): string {
  if (typeof value !== 'string') {
    return 'none';
  }
  const code = value.trim();
  return SAFE_CODE_PATTERN.test(code) ? code : 'unrecognized';
}

export function logPaymentDebug(event: string, fields: Record<string, string | number | boolean> = {}) {
  if (typeof __DEV__ === 'undefined' || !__DEV__) {
    return;
  }

  const parts = Object.entries(fields).map(([name, value]) => `${name}=${formatDebugValue(value)}`);
  console.log(['[BOULIO_PAYMENT_DEBUG]', event, ...parts].join(' '));
}

function formatDebugValue(value: string | number | boolean) {
  if (typeof value !== 'string') {
    return String(value);
  }
  if (/sk_|rk_|pk_|whsec_|pi_|secret|bearer|token/i.test(value)) {
    return 'redacted';
  }
  return value;
}

export function beginPaymentAttempt(lock: PaymentAttemptLock) {
  if (lock.current) {
    return false;
  }
  lock.current = true;
  return true;
}

export function endPaymentAttempt(lock: PaymentAttemptLock) {
  lock.current = false;
}

export function isNativePaymentPlatform(platform: PaymentPlatform) {
  return platform === 'ios' || platform === 'android';
}

export function canUsePublishableKey(publishableKey: string) {
  const keyClass = classifyPublishableKey(publishableKey);
  return keyClass === 'live' || keyClass === 'test';
}

export function purchaseMatchesOrder(
  order: TopUpOrderRecord | null,
  purchase: { productId: string; recipientPhone: string; senderPhone?: string | null; senderEmail?: string | null }
) {
  if (!order || order.productId !== purchase.productId || order.recipientPhone !== purchase.recipientPhone) {
    return false;
  }
  if (purchase.senderPhone && order.senderPhone !== purchase.senderPhone) {
    return false;
  }
  if (purchase.senderEmail !== undefined && (order.senderEmail ?? null) !== (purchase.senderEmail || null)) {
    return false;
  }
  return true;
}

export function orderCanBeReused(
  order: TopUpOrderRecord | null,
  purchase: { productId: string; recipientPhone: string; senderPhone?: string | null; senderEmail?: string | null }
) {
  if (!purchaseMatchesOrder(order, purchase) || !order || isBackendPaymentConfirmed(order)) {
    return false;
  }
  return order.status === 'pending_payment' || order.status === 'draft';
}

export function isBackendPaymentConfirmed(order: TopUpOrderRecord) {
  return (
    order.paymentStatus === 'paid' ||
    order.status === 'paid' ||
    order.status === 'processing' ||
    order.status === 'completed'
  );
}

export function isAirtimeDelivered(order: TopUpOrderRecord) {
  return order.status === 'completed' || order.supplierStatus === 'successful';
}

export function classifySheetError(error: SheetError): 'completed' | 'canceled' | 'failed' {
  if (!error) {
    return 'completed';
  }
  if (error.code === 'Canceled') {
    return 'canceled';
  }
  return 'failed';
}

export function restartDecision(order: TopUpOrderRecord | null): 'resume' | 'confirmed' | 'discard' {
  if (!order) {
    return 'discard';
  }
  if (isBackendPaymentConfirmed(order)) {
    return 'confirmed';
  }
  if (order.status === 'pending_payment' || order.status === 'draft') {
    return 'resume';
  }
  return 'discard';
}

export function redactPaymentText(value: string) {
  return value.replace(SENSITIVE_PATTERN, '[redacted]');
}

export function paymentEventProperties(input: {
  phase: Exclude<PaymentAttemptPhase, 'preparing'>;
  priceUsd: number;
  customerKind?: 'guest' | 'registered';
  payingRelationship?: 'first' | 'returning';
}) {
  return {
    phase: input.phase,
    price_usd: input.priceUsd,
    ...(input.customerKind ? { customer_kind: input.customerKind } : {}),
    ...(input.payingRelationship ? { paying_relationship: input.payingRelationship } : {}),
  };
}

export function containsSensitivePaymentData(value: unknown) {
  const text = JSON.stringify(value);
  return /sk_(live|test)_|rk_(live|test)_|pi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+|client_secret/i.test(text);
}

export function buildTopUpReviewRows(input: {
  recipientLabel: string | null;
  recipientName: string;
  phone: string;
  carrier: string;
  productName: string;
  amountUsd: number;
  serviceFeeUsd: number;
  totalUsd: number;
  labels: {
    recipientReceives: string;
    customerPays: string;
    servicePrice: string;
    serviceFee: string;
    phoneNumber: string;
    recipientName: string;
    carrier: string;
    product: string;
    senderPhone?: string;
    senderEmail?: string;
  };
  senderPhone?: string | null;
  senderEmail?: string | null;
  formatMoney: (value: number) => string;
}): TopUpReviewRow[] {
  const rows: TopUpReviewRow[] = [];
  if (input.recipientLabel) {
    rows.push({ label: input.labels.recipientReceives, value: input.recipientLabel, prominent: true });
  }
  rows.push({ label: input.labels.carrier, value: input.carrier });
  if (input.senderPhone && input.labels.senderPhone) {
    rows.push({ label: input.labels.senderPhone, value: input.senderPhone });
  }
  rows.push({ label: input.labels.phoneNumber, value: input.phone });
  if (input.senderEmail && input.labels.senderEmail) {
    rows.push({ label: input.labels.senderEmail, value: input.senderEmail });
  }
  if (input.recipientName.trim()) {
    rows.push({ label: input.labels.recipientName, value: input.recipientName.trim() });
  }
  rows.push({ label: input.labels.product, value: input.productName });
  rows.push({ label: input.labels.customerPays, value: input.formatMoney(input.totalUsd), strong: true });
  rows.push({ label: input.labels.servicePrice, value: input.formatMoney(input.amountUsd) });
  rows.push({ label: input.labels.serviceFee, value: input.formatMoney(input.serviceFeeUsd) });
  return rows;
}

export async function resumeUnresolvedTopUpOrder(input: {
  readOrderId: () => Promise<string | null>;
  fetchOrder: (orderId: string) => Promise<TopUpOrderRecord | null>;
  clearOrderId: () => Promise<void>;
}): Promise<{ decision: 'resume' | 'confirmed' | 'discard'; order: TopUpOrderRecord | null }> {
  const orderId = await input.readOrderId();
  if (!orderId) {
    return { decision: 'discard', order: null };
  }
  const order = await input.fetchOrder(orderId);
  const decision = restartDecision(order);
  if (decision === 'discard') {
    await input.clearOrderId();
    return { decision, order: null };
  }
  return { decision, order };
}

export async function runTopUpPayment(input: {
  platform: PaymentPlatform;
  publishableKey: string;
  purchase: { productId: string; recipientPhone: string; senderPhone?: string | null; senderEmail?: string | null };
  existingOrder: TopUpOrderRecord | null;
  inFlight: boolean;
  createOrder: () => Promise<TopUpOrderRecord>;
  requestPayment: (orderId: string) => Promise<TopUpPaymentRequest>;
  initPaymentSheet: (clientSecret: string) => Promise<SheetError>;
  presentPaymentSheet: () => Promise<SheetError>;
  refreshOrder: (orderId: string) => Promise<TopUpOrderRecord>;
  rememberOrderId: (orderId: string | null) => Promise<void>;
  wait: (ms: number) => Promise<void>;
  confirmationAttempts?: number;
  confirmationDelayMs?: number;
}): Promise<TopUpPaymentSessionResult> {
  if (input.inFlight) {
    return emptyResult('preparing', input.existingOrder);
  }

  if (!isNativePaymentPlatform(input.platform)) {
    return emptyResult('web_unavailable', input.existingOrder);
  }

  const keyClass = classifyPublishableKey(input.publishableKey);
  logPaymentDebug('publishable_key', { keyClass });
  if (!canUsePublishableKey(input.publishableKey)) {
    logPaymentDebug('unavailable', {
      reason: keyClass === 'missing' ? 'publishable_key_missing' : 'publishable_key_invalid',
      keyClass,
    });
    return emptyResult('unavailable', input.existingOrder);
  }

  if (
    purchaseMatchesOrder(input.existingOrder, input.purchase) &&
    input.existingOrder &&
    isBackendPaymentConfirmed(input.existingOrder)
  ) {
    return {
      ...emptyResult('confirmed', input.existingOrder),
      delivered: isAirtimeDelivered(input.existingOrder),
    };
  }

  let order = orderCanBeReused(input.existingOrder, input.purchase) ? input.existingOrder : null;
  let createdOrder = false;
  if (!order) {
    try {
      order = await input.createOrder();
      createdOrder = true;
      logPaymentDebug('order_creation', { ok: true, created: true });
    } catch (error) {
      logPaymentDebug('order_creation', {
        ok: false,
        created: false,
        code: sanitizePaymentCode(error instanceof Error ? error.message : null),
      });
      return {
        ...emptyResult('unsuccessful', null),
        failureMessage: error instanceof Error ? error.message : null,
      };
    }
  } else {
    logPaymentDebug('order_creation', { ok: true, created: false });
  }

  await input.rememberOrderId(order.id);
  let payment: TopUpPaymentRequest;
  try {
    logPaymentDebug('create_payment_invoke', { targetType: 'topup_order' });
    payment = await input.requestPayment(order.id);
  } catch {
    logPaymentDebug('unavailable', { reason: 'payment_request_threw' });
    return { ...emptyResult('unavailable', order), createdOrder, requestedPayment: true };
  }

  if (payment.status === 'already_paid') {
    return finishFromBackend(order, createdOrder, true, false, false, input);
  }

  if (payment.status !== 'payment_intent_ready' || !payment.clientSecret) {
    const phase = payment.status === 'unavailable' ? 'unavailable' : 'unsuccessful';
    logPaymentDebug(phase, {
      reason: phase === 'unavailable' ? 'mapped_payment_status' : 'payment_not_ready',
      status: payment.status,
      clientSecretPresent: Boolean(payment.clientSecret),
    });
    return {
      ...emptyResult(phase, order),
      createdOrder,
      requestedPayment: true,
    };
  }

  const clientSecret = payment.clientSecret;
  const initError = await input.initPaymentSheet(clientSecret);
  logPaymentDebug('init_payment_sheet', { ok: !initError, code: sanitizePaymentCode(initError?.code) });
  if (initError) {
    return { ...emptyResult('unsuccessful', order), createdOrder, requestedPayment: true, initializedSheet: true };
  }

  const presentError = await input.presentPaymentSheet();
  logPaymentDebug('present_payment_sheet', { ok: !presentError, code: sanitizePaymentCode(presentError?.code) });
  const presented = classifySheetError(presentError);
  if (presented === 'canceled') {
    return {
      ...emptyResult('canceled', order),
      createdOrder,
      requestedPayment: true,
      initializedSheet: true,
      presentedSheet: true,
    };
  }
  if (presented === 'failed') {
    return {
      ...emptyResult('unsuccessful', order),
      createdOrder,
      requestedPayment: true,
      initializedSheet: true,
      presentedSheet: true,
    };
  }

  return finishFromBackend(order, createdOrder, true, true, true, input);
}

async function finishFromBackend(
  order: TopUpOrderRecord,
  createdOrder: boolean,
  requestedPayment: boolean,
  initializedSheet: boolean,
  presentedSheet: boolean,
  input: {
    refreshOrder: (orderId: string) => Promise<TopUpOrderRecord>;
    rememberOrderId: (orderId: string | null) => Promise<void>;
    wait: (ms: number) => Promise<void>;
    confirmationAttempts?: number;
    confirmationDelayMs?: number;
  }
): Promise<TopUpPaymentSessionResult> {
  const attempts = input.confirmationAttempts ?? 4;
  let latest = order;
  try {
    latest = await input.refreshOrder(order.id);
    for (let attempt = 1; attempt < attempts && !isBackendPaymentConfirmed(latest); attempt += 1) {
      await input.wait(input.confirmationDelayMs ?? 1000);
      latest = await input.refreshOrder(order.id);
    }
  } catch {
    return {
      phase: 'processing',
      order,
      createdOrder,
      requestedPayment,
      initializedSheet,
      presentedSheet,
      markedPaidLocally: false,
      delivered: false,
    };
  }

  if (!isBackendPaymentConfirmed(latest)) {
    return {
      phase: 'processing',
      order: latest,
      createdOrder,
      requestedPayment,
      initializedSheet,
      presentedSheet,
      markedPaidLocally: false,
      delivered: false,
    };
  }

  await input.rememberOrderId(null);
  return {
    phase: 'confirmed',
    order: latest,
    createdOrder,
    requestedPayment,
    initializedSheet,
    presentedSheet,
    markedPaidLocally: false,
    delivered: isAirtimeDelivered(latest),
  };
}

function emptyResult(phase: PaymentAttemptPhase, order: TopUpOrderRecord | null): TopUpPaymentSessionResult {
  return {
    phase,
    order,
    createdOrder: false,
    requestedPayment: false,
    initializedSheet: false,
    presentedSheet: false,
    markedPaidLocally: false,
    delivered: order ? isAirtimeDelivered(order) : false,
  };
}
