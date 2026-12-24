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

export type AdminRefundExecutionStatus =
  | 'prepared'
  | 'submitting'
  | 'pending'
  | 'outcome_unknown'
  | 'reconciliation_required'
  | 'reconciled'
  | 'failed';

export type AdminRefundExecutionRecord = {
  request_id: string;
  order_id: string;
  stripe_environment: 'test' | 'live';
  amount_cents: number;
  reason: string;
  stripe_refund_id: string | null;
  execution_status: AdminRefundExecutionStatus;
  created_at: string;
  updated_at: string;
};

export type AdminRefundExecutionListResult =
  | {
      ok: true;
      order_id: string;
      stripe_environment: 'test' | 'live' | null;
      execution_enabled: boolean;
      unresolved: AdminRefundExecutionRecord[];
      history: AdminRefundExecutionRecord[];
    }
  | {
      ok: false;
      code: string;
      message?: string;
    };

export async function fetchAdminRefundExecutions(
  orderId: string,
): Promise<AdminRefundExecutionListResult> {
  return (await sendAdminFulfillmentRequest({
    action: 'list_refund_executions',
    target_type: 'topup_order',
    target_id: orderId,
  })) as AdminRefundExecutionListResult;
}

export async function executeAdminRefund(input: {
  orderId: string;
  requestId: string;
  amountCents: number;
  reason: string;
}): Promise<AdminFulfillmentActionResult> {
  return await sendAdminFulfillmentRequest({
    action: 'execute_refund',
    target_type: 'topup_order',
    target_id: input.orderId,
    request_id: input.requestId,
    refund_amount_cents: input.amountCents,
    refund_reason: input.reason.trim(),
    confirmation: 'EXECUTE_REFUND',
  });
}

export async function recoverAdminRefund(
  orderId: string,
  requestId: string,
): Promise<AdminFulfillmentActionResult> {
  return await sendAdminFulfillmentRequest({
    action: 'recover_refund',
    target_type: 'topup_order',
    target_id: orderId,
    request_id: requestId,
  });
}

export async function cancelAdminRefund(
  orderId: string,
  requestId: string,
  reason: string,
): Promise<AdminFulfillmentActionResult> {
  return await sendAdminFulfillmentRequest({
    action: 'cancel_refund',
    target_type: 'topup_order',
    target_id: orderId,
    request_id: requestId,
    refund_reason: reason.trim(),
    confirmation: 'CANCEL_REFUND',
  });
}

export type AdminCommercialRefundExecutionRecord = {
  execution_id: string;
  request_id: string;
  account_id: string;
  funding_id: string;
  stripe_environment: 'test' | 'live';
  amount_cents: number;
  stripe_refund_id: string | null;
  execution_status: AdminRefundExecutionStatus;
  created_at: string;
  updated_at: string;
};

export type AdminCommercialRefundExecutionListResult =
  | {
      ok: true;
      request_id: string;
      stripe_environment: 'test' | 'live' | null;
      execution_enabled: boolean;
      unresolved: AdminCommercialRefundExecutionRecord | null;
      history: AdminCommercialRefundExecutionRecord[];
    }
  | {
      ok: false;
      code?: string;
      message?: string;
    };

export type AdminCommercialRefundActionResult = {
  ok: boolean;
  code?: string;
  message?: string;
  execution_id?: string;
  execution_status?: AdminRefundExecutionStatus;
  stripe_refund_id?: string | null;
  recovery_required?: boolean;
  audit_warning?: boolean;
};

export async function fetchAdminCommercialRefundExecutions(
  requestId: string,
): Promise<AdminCommercialRefundExecutionListResult> {
  return (await sendAdminFulfillmentRequest({
    action: 'commercial_refund_executions',
    request_id: requestId,
  })) as AdminCommercialRefundExecutionListResult;
}

export async function executeAdminCommercialRefund(input: {
  requestId: string;
  executionId: string;
  amountCents: number;
  reason: string;
}): Promise<AdminCommercialRefundActionResult> {
  return (await sendAdminFulfillmentRequest({
    action: 'commercial_refund_execute',
    request_id: input.requestId,
    execution_id: input.executionId,
    refund_amount_cents: input.amountCents,
    refund_reason: input.reason.trim(),
    confirmation: 'EXECUTE_REFUND',
  })) as AdminCommercialRefundActionResult;
}

export async function recoverAdminCommercialRefund(
  requestId: string,
  executionId: string,
): Promise<AdminCommercialRefundActionResult> {
  return (await sendAdminFulfillmentRequest({
    action: 'commercial_refund_recover',
    request_id: requestId,
    execution_id: executionId,
  })) as AdminCommercialRefundActionResult;
}

export async function cancelAdminCommercialRefund(
  requestId: string,
  executionId: string,
  reason: string,
): Promise<AdminCommercialRefundActionResult> {
  return (await sendAdminFulfillmentRequest({
    action: 'commercial_refund_cancel',
    request_id: requestId,
    execution_id: executionId,
    refund_reason: reason.trim(),
    confirmation: 'CANCEL_REFUND',
  })) as AdminCommercialRefundActionResult;
}


export type AdminSupplierBalance = {
  id: number;
  unit: string;
  available: number;
  holding: number;
  credit_limit: number;
};

export type AdminSupplierBalanceResult =
  | {
      ok: true;
      supplier: 'dtone';
      environment: 'preproduction' | 'production';
      retrieved_at: string;
      balances: AdminSupplierBalance[];
    }
  | {
      ok: false;
      code: string;
      message?: string;
    };

export async function fetchAdminSupplierBalance():
  Promise<AdminSupplierBalanceResult> {
  return (await sendAdminFulfillmentRequest({
    action: 'supplier_balance',
  })) as AdminSupplierBalanceResult;
}
