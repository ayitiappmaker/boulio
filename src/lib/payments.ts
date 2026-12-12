import { Linking, Platform } from 'react-native';

import { getCurrentSession } from '@/lib/auth';
import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
import { logPaymentDebug, sanitizePaymentCode } from '@/lib/paymentDebug';
import { isSupabaseConfigured } from '@/lib/supabase';
import type { PaymentMethodType, PaymentTargetType } from '@/lib/paymentFlow';

export type PaymentPreparationResult = {
  status: 'not_implemented' | 'checkout_created' | 'payment_intent_ready' | 'already_paid' | 'error';
  targetType: PaymentTargetType;
  targetId: string;
  paymentMethod: PaymentMethodType;
  message: string;
  code?: string;
  checkoutUrl?: string | null;
  sessionId?: string | null;
  clientSecret?: string | null;
  paymentIntentId?: string | null;
};

const PLACEHOLDER_MESSAGE = 'Online payment will be connected soon.';
const PAYMENT_ENDPOINT_PATH = '/functions/v1/create-payment';
const SUPABASE_ANON_KEY = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_ANON_KEY');

export async function createPaymentForTopUpOrder(orderId: string): Promise<PaymentPreparationResult> {
  const placeholder = buildPlaceholderResult('topup_order', orderId);
  const payload = await postPaymentRequest('topup_order', orderId);
  if (!payload) {
    return placeholder;
  }

  if (payload.code === 'ORDER_ALREADY_PAID') {
    return {
      ...placeholder,
      status: 'already_paid',
      code: payload.code,
      message: payload.message ?? 'This order is already paid.',
      checkoutUrl: null,
    };
  }

  if (payload.client_secret && payload.payment_intent_id) {
    return {
      ...placeholder,
      status: 'payment_intent_ready',
      paymentMethod: 'card',
      code: payload.code ?? 'PAYMENT_INTENT_CREATED',
      message: payload.message ?? 'Payment ready.',
      checkoutUrl: null,
      clientSecret: payload.client_secret,
      paymentIntentId: payload.payment_intent_id,
    };
  }

  return {
    ...placeholder,
    code: payload.code ?? placeholder.code,
    message: payload.message ?? placeholder.message,
    checkoutUrl: null,
  };
}

export async function createPaymentForDataRequest(
  requestIdOrCode: string
): Promise<PaymentPreparationResult> {
  return requestPaymentPlaceholder('data_request', requestIdOrCode);
}

type PaymentResponsePayload = {
  ok?: boolean;
  code?: string;
  message?: string;
  checkout_url?: string;
  session_id?: string;
  client_secret?: string;
  payment_intent_id?: string;
};

async function requestPaymentPlaceholder(
  targetType: PaymentTargetType,
  targetId: string
): Promise<PaymentPreparationResult> {
  const placeholder = buildPlaceholderResult(targetType, targetId);
  const payload = await postPaymentRequest(targetType, targetId);
  if (!payload) {
    return placeholder;
  }

  if (payload.checkout_url) {
    return {
      status: 'checkout_created',
      targetType,
      targetId,
      paymentMethod: 'card',
      message: payload.message ?? PLACEHOLDER_MESSAGE,
      code: payload.code ?? 'CHECKOUT_SESSION_CREATED',
      checkoutUrl: payload.checkout_url,
      sessionId: payload.session_id ?? null,
    };
  }

  return {
    ...placeholder,
    status: 'not_implemented',
    code: payload.code ?? 'PAYMENT_NOT_ENABLED',
    message: payload.message ?? PLACEHOLDER_MESSAGE,
  };
}

async function postPaymentRequest(targetType: PaymentTargetType, targetId: string): Promise<PaymentResponsePayload | null> {
  if (!isSupabaseConfigured) {
    logPaymentDebug('create_payment', { outcome: 'supabase_not_configured', httpStatus: 0, code: 'none', clientSecretPresent: false });
    return null;
  }

  const baseUrl = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_URL').replace(/\/$/, '');
  if (!baseUrl) {
    logPaymentDebug('create_payment', { outcome: 'missing_base_url', httpStatus: 0, code: 'none', clientSecretPresent: false });
    return null;
  }

  logPaymentDebug('create_payment_invoke', { targetType });
  try {
    const session = await getCurrentSession();
    const response = await fetch(`${baseUrl}${PAYMENT_ENDPOINT_PATH}`, {
      method: 'POST',
      headers: buildRequestHeaders(session?.access_token ?? null),
      body: JSON.stringify({
        target_type: targetType,
        target_id: targetId,
      }),
    });
    if (response.status === 401 || response.status === 403) {
      logPaymentDebug('create_payment', { outcome: 'http_rejected', httpStatus: response.status, code: 'none', clientSecretPresent: false });
      return null;
    }
    const payload = (await response.json().catch(() => null)) as PaymentResponsePayload | null;
    if (!payload) {
      logPaymentDebug('create_payment', { outcome: 'invalid_json', httpStatus: response.status, code: 'none', clientSecretPresent: false });
      return null;
    }
    logPaymentDebug('create_payment', {
      outcome: 'response',
      httpStatus: response.status,
      code: sanitizePaymentCode(payload.code),
      clientSecretPresent: typeof payload.client_secret === 'string' && payload.client_secret.length > 0,
    });
    return payload;
  } catch {
    logPaymentDebug('create_payment', { outcome: 'transport_error', httpStatus: 0, code: 'none', clientSecretPresent: false });
    return null;
  }
}

function buildPlaceholderResult(
  targetType: PaymentTargetType,
  targetId: string
): PaymentPreparationResult {
  return {
    status: 'not_implemented',
    targetType,
    targetId,
    paymentMethod: 'placeholder',
    message: PLACEHOLDER_MESSAGE,
    code: 'PAYMENT_NOT_ENABLED',
    checkoutUrl: null,
    sessionId: null,
  };
}

function buildRequestHeaders(accessToken: string | null) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (SUPABASE_ANON_KEY) {
    headers.apikey = SUPABASE_ANON_KEY;
  }

  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  return headers;
}

export async function openCheckoutUrl(checkoutUrl: string) {
  if (!checkoutUrl) {
    return;
  }

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.location.assign(checkoutUrl);
    return;
  }

  await Linking.openURL(checkoutUrl);
}
