import { getCurrentSession } from '@/lib/auth';
import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
import { isSupabaseConfigured } from '@/lib/supabase';
import {
  buildReconcileRefundRequest,
  canReconcileExistingStripeRefund,
  canRequestSupplierRecovery,
  canRunAdminCheckStatus,
  canRunAdminDryRun,
  canRunAdminLiveManual,
  canRunUnsafeFulfillmentAction,
  canSendFirstFulfillment,
  formatPaymentStatusLabel,
  getReconcileRefundMessage,
  getRefundDisplayLabel,
  getUnsafeFulfillmentBlockReason,
  formatRecordedRefundAmount,
  hasRecordedRefund,
  isFullRefund,
  isPartialRefund,
  isReconcileRefundSuccess,
  isRefundInformationAvailable,
  normalizeAdminOrderRefundFields,
  REFUND_INFO_UNAVAILABLE_MESSAGE,
  validateStripeRefundIdInput,
} from '@/lib/adminRefundReconcileUi';

export {
  buildReconcileRefundRequest,
  canReconcileExistingStripeRefund,
  canRequestSupplierRecovery,
  canRunAdminCheckStatus,
  canRunAdminDryRun,
  canRunAdminLiveManual,
  canRunUnsafeFulfillmentAction,
  canSendFirstFulfillment,
  formatPaymentStatusLabel,
  formatRecordedRefundAmount,
  getReconcileRefundMessage,
  getRefundDisplayLabel,
  getUnsafeFulfillmentBlockReason,
  hasRecordedRefund,
  isFullRefund,
  isPartialRefund,
  isReconcileRefundSuccess,
  isRefundInformationAvailable,
  REFUND_INFO_UNAVAILABLE_MESSAGE,
  validateStripeRefundIdInput,
};

const ADMIN_FULFILLMENT_FUNCTION_PATH = '/functions/v1/admin-fulfillment-action';
const SUPABASE_URL = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_URL').replace(/\/$/, '');
const SUPABASE_ANON_KEY = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_ANON_KEY');

export type AdminFulfillmentAction = 'dry_run' | 'live_manual' | 'check_status';

export type AdminFulfillmentLogRecord = {
  id: string;
  createdAt: string;
  adminUserId: string | null;
  adminEmail: string | null;
  action: string;
  targetType: string;
  targetId: string;
  orderStatusBefore: string | null;
  supplierStatusBefore: string | null;
  orderStatusAfter: string | null;
  supplierStatusAfter: string | null;
  ok: boolean | null;
  responseCode: string | null;
  responseMessage: string | null;
  supplierReference: string | null;
  dtoneTransactionId: string | null;
  safeResponse: Record<string, unknown> | null;
};

export type AdminFulfillmentOrderRecord = {
  id: string;
  createdAt: string;
  carrier: string;
  productName: string;
  recipientPhone: string;
  totalUsd: number;
  paymentStatus: string;
  status: string;
  supplierStatus: string | null;
  supplierReference: string | null;
  productId: string | null;
  refundedAmountUsd: number | null;
  refundConflict: string | null;
};

export type AdminFulfillmentListResult =
  | {
      ok: true;
      action: 'list';
      message: string;
      orders: AdminFulfillmentOrderRecord[];
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

export type AdminFulfillmentLogListResult =
  | {
      ok: true;
      action: 'list_logs';
      message: string;
      logs: AdminFulfillmentLogRecord[];
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

export type AdminFulfillmentActionResult =
  | Record<string, unknown>
  | {
      ok: false;
      code: string;
      message: string;
    };

export type AdminRefundReconcileResult =
  | {
      ok: true;
      action: 'reconcile_refund';
      code: 'APPLIED' | 'IDEMPOTENT_REPLAY' | string;
      message: string;
      order_id?: string;
      stripe_refund_id?: string;
      refunded_amount_usd?: number | null;
      payment_status?: string | null;
      refund_conflict?: string | null;
      actor?: string;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

export function normalizeAdminOrderRecord(raw: Record<string, unknown>): AdminFulfillmentOrderRecord {
  const refundFields = normalizeAdminOrderRefundFields(raw);
  return {
    id: String(raw.id ?? ''),
    createdAt: String(raw.createdAt ?? ''),
    carrier: String(raw.carrier ?? ''),
    productName: String(raw.productName ?? ''),
    recipientPhone: String(raw.recipientPhone ?? ''),
    totalUsd: Number(raw.totalUsd ?? 0),
    paymentStatus: String(raw.paymentStatus ?? ''),
    status: String(raw.status ?? ''),
    supplierStatus: (raw.supplierStatus as string | null | undefined) ?? null,
    supplierReference: (raw.supplierReference as string | null | undefined) ?? null,
    productId: (raw.productId as string | null | undefined) ?? null,
    refundedAmountUsd: refundFields.refundedAmountUsd,
    refundConflict: refundFields.refundConflict,
  };
}

export async function fetchAdminFulfillmentOrders(): Promise<AdminFulfillmentListResult> {
  const result = (await sendAdminFulfillmentRequest({ action: 'list' })) as AdminFulfillmentListResult;
  if (!result.ok) {
    return result;
  }
  return {
    ...result,
    orders: result.orders.map((order) =>
      normalizeAdminOrderRecord(order as unknown as Record<string, unknown>)
    ),
  };
}

export async function fetchAdminFulfillmentLogs(): Promise<AdminFulfillmentLogListResult> {
  return (await sendAdminFulfillmentRequest({ action: 'list_logs' })) as AdminFulfillmentLogListResult;
}

export async function runAdminFulfillmentAction(
  action: AdminFulfillmentAction,
  targetId: string,
  reprocessingReason?: string,
): Promise<AdminFulfillmentActionResult> {
  return (await sendAdminFulfillmentRequest({
    action,
    target_type: 'topup_order',
    target_id: targetId,
    ...(reprocessingReason !== undefined
      ? { reprocessing_reason: reprocessingReason.trim() }
      : {}),
  })) as AdminFulfillmentActionResult;
}

export async function runAdminRefundReconcile(
  orderId: string,
  stripeRefundId: string,
): Promise<AdminRefundReconcileResult> {
  const validated = validateStripeRefundIdInput(stripeRefundId);
  if (!validated.ok) {
    return {
      ok: false,
      code: validated.code,
      message: validated.message,
    };
  }

  return (await sendAdminFulfillmentRequest(
    buildReconcileRefundRequest(orderId, validated.stripeRefundId)
  )) as AdminRefundReconcileResult;
}

async function sendAdminFulfillmentRequest(
  body: Record<string, unknown>,
): Promise<AdminFulfillmentListResult | AdminFulfillmentActionResult | AdminRefundReconcileResult> {
  if (!isSupabaseConfigured || !SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return {
      ok: false as const,
      code: 'ADMIN_FULFILLMENT_NOT_CONFIGURED',
      message: 'Admin fulfillment is not configured.',
    };
  }

  const session = await getCurrentSession();
  if (!session?.access_token) {
    return {
      ok: false as const,
      code: 'ADMIN_ACCESS_DENIED',
      message: 'You do not have access to this page.',
    };
  }

  try {
    const response = await fetch(`${SUPABASE_URL}${ADMIN_FULFILLMENT_FUNCTION_PATH}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload) {
      return {
        ok: false as const,
        code: 'ADMIN_FULFILLMENT_INVALID_RESPONSE',
        message: 'Admin fulfillment returned an invalid response.',
      };
    }

    return payload;
  } catch {
    return {
      ok: false as const,
      code: 'ADMIN_FULFILLMENT_REQUEST_FAILED',
      message: 'Admin fulfillment request failed.',
    };
  }
}
