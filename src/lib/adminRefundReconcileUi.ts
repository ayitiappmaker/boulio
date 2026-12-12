/**
 * Pure helpers for admin Stripe refund reconciliation UI.
 * Kept free of Expo/auth imports so targeted scripts can exercise them.
 */

export type AdminRefundOrderView = {
  id?: string;
  paymentStatus: string;
  /** Explicit refund amount from the server. `null` means missing or invalid. */
  refundedAmountUsd: number | null;
  totalUsd: number;
  status?: string;
  supplierStatus?: string | null;
  supplierReference?: string | null;
};

export const REFUND_INFO_UNAVAILABLE_MESSAGE =
  'Refund information is unavailable. Refresh to reload this order before fulfilling.';

export function isRefundInformationAvailable(
  order: Pick<AdminRefundOrderView, 'refundedAmountUsd'>
) {
  return (
    typeof order.refundedAmountUsd === 'number' &&
    Number.isFinite(order.refundedAmountUsd) &&
    order.refundedAmountUsd >= 0
  );
}

export function hasRecordedRefund(order: Pick<AdminRefundOrderView, 'paymentStatus' | 'refundedAmountUsd'>) {
  if (order.paymentStatus === 'refunded') {
    return true;
  }
  return isRefundInformationAvailable(order) && (order.refundedAmountUsd as number) > 0;
}

export function isPartialRefund(order: Pick<AdminRefundOrderView, 'paymentStatus' | 'refundedAmountUsd' | 'totalUsd'>) {
  if (!isRefundInformationAvailable(order)) {
    return false;
  }
  const refunded = order.refundedAmountUsd as number;
  return refunded > 0 && order.paymentStatus === 'paid' && refunded < Number(order.totalUsd) - 0.001;
}

export function isFullRefund(order: Pick<AdminRefundOrderView, 'paymentStatus' | 'refundedAmountUsd' | 'totalUsd'>) {
  if (order.paymentStatus === 'refunded') {
    return true;
  }
  if (!isRefundInformationAvailable(order)) {
    return false;
  }
  const refunded = order.refundedAmountUsd as number;
  return refunded > 0 && refunded >= Number(order.totalUsd) - 0.001;
}

/** Paid orders, including already partially refunded ones. Fully refunded orders are display-only. */
export function canReconcileExistingStripeRefund(
  order: Pick<AdminRefundOrderView, 'paymentStatus' | 'refundedAmountUsd' | 'totalUsd'>
) {
  if (!isRefundInformationAvailable(order)) {
    return false;
  }
  if (order.paymentStatus === 'paid') {
    return true;
  }
  return isPartialRefund(order);
}

export function validateStripeRefundIdInput(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: false as const, code: 'REFUND_ID_REQUIRED', message: 'Enter the existing Stripe refund ID.' };
  }
  if (!trimmed.startsWith('re_')) {
    return {
      ok: false as const,
      code: 'REFUND_ID_INVALID',
      message: 'Stripe refund IDs must begin with re_.',
    };
  }
  return { ok: true as const, stripeRefundId: trimmed };
}

export function buildReconcileRefundRequest(orderId: string, stripeRefundId: string) {
  return {
    action: 'reconcile_refund' as const,
    target_type: 'topup_order' as const,
    target_id: orderId,
    stripe_refund_id: stripeRefundId,
  };
}

export function isReconcileRefundSuccess(response: { ok?: unknown; code?: unknown } | null | undefined) {
  if (typeof response !== 'object' || response === null || response.ok !== true) {
    return false;
  }
  const code = String(response.code ?? '').toUpperCase();
  return code === 'APPLIED' || code === 'IDEMPOTENT_REPLAY';
}

export function getReconcileRefundMessage(response: { code?: unknown; message?: unknown } | null | undefined) {
  if (typeof response !== 'object' || response === null) {
    return null;
  }
  const code = String(response.code ?? '').toUpperCase();
  const message = response.message;
  if (code === 'IDEMPOTENT_REPLAY') {
    return typeof message === 'string' && message.trim()
      ? message
      : 'This Stripe refund was already recorded. No additional refund was created.';
  }
  return typeof message === 'string' && message.trim() ? message : null;
}

export function formatPaymentStatusLabel(
  order: Pick<AdminRefundOrderView, 'paymentStatus' | 'refundedAmountUsd' | 'totalUsd'>
) {
  if (!isRefundInformationAvailable(order)) {
    return order.paymentStatus;
  }
  if (isFullRefund(order)) {
    return 'refunded';
  }
  if (isPartialRefund(order)) {
    return `paid (partial refund)`;
  }
  return order.paymentStatus;
}

export function getRefundDisplayLabel(
  order: Pick<AdminRefundOrderView, 'paymentStatus' | 'refundedAmountUsd' | 'totalUsd'>
) {
  if (!isRefundInformationAvailable(order)) {
    return 'Unavailable';
  }
  const refunded = order.refundedAmountUsd as number;
  if (refunded <= 0 && order.paymentStatus !== 'refunded') {
    return 'None';
  }
  if (isFullRefund(order)) {
    return `Full · $${refunded.toFixed(2)}`;
  }
  if (isPartialRefund(order)) {
    return `Partial · $${refunded.toFixed(2)}`;
  }
  return `$${refunded.toFixed(2)}`;
}

export function formatRecordedRefundAmount(order: Pick<AdminRefundOrderView, 'refundedAmountUsd'>) {
  if (!isRefundInformationAvailable(order)) {
    return 'Unavailable';
  }
  return `$${(order.refundedAmountUsd as number).toFixed(2)}`;
}

/**
 * Unsafe send/retry actions stay blocked once any refund amount is recorded,
 * or when refund information is missing/invalid.
 */
export function canRunUnsafeFulfillmentAction(
  order: Pick<AdminRefundOrderView, 'paymentStatus' | 'refundedAmountUsd'>
) {
  if (!isRefundInformationAvailable(order)) {
    return false;
  }
  return !hasRecordedRefund(order);
}

export function canRunAdminDryRun(
  order: Pick<AdminRefundOrderView, 'paymentStatus' | 'refundedAmountUsd' | 'status'>
) {
  return (
    canRunUnsafeFulfillmentAction(order) &&
    order.paymentStatus === 'paid' &&
    (order.status === 'paid' || order.status === 'processing')
  );
}

function normalizeOptionalText(value: string | null | undefined) {
  return value?.trim() ?? '';
}

export function canSendFirstFulfillment(
  order: Pick<AdminRefundOrderView, 'paymentStatus' | 'status' | 'supplierStatus' | 'supplierReference'>
) {
  return (
    order.paymentStatus === 'paid' &&
    (order.status === 'paid' || order.status === 'processing') &&
    (order.supplierStatus == null || order.supplierStatus !== 'successful') &&
    !normalizeOptionalText(order.supplierReference)
  );
}

export function canRequestSupplierRecovery(
  order: Pick<AdminRefundOrderView, 'paymentStatus' | 'status' | 'supplierStatus' | 'supplierReference'>
) {
  return (
    order.paymentStatus === 'paid' &&
    Boolean(normalizeOptionalText(order.supplierReference)) &&
    order.status !== 'completed' &&
    (order.supplierStatus === 'failed' || order.supplierStatus === 'pending')
  );
}

export function canRunAdminLiveManual(
  order: Pick<
    AdminRefundOrderView,
    'paymentStatus' | 'refundedAmountUsd' | 'status' | 'supplierStatus' | 'supplierReference'
  >
) {
  if (!canRunUnsafeFulfillmentAction(order)) {
    return false;
  }
  return canSendFirstFulfillment(order) || canRequestSupplierRecovery(order);
}

export function canRunAdminCheckStatus(
  order: Pick<AdminRefundOrderView, 'paymentStatus' | 'status' | 'supplierStatus' | 'supplierReference'>
) {
  const paymentOk = order.paymentStatus === 'paid' || order.paymentStatus === 'refunded';
  return (
    paymentOk &&
    Boolean(normalizeOptionalText(order.supplierReference)) &&
    order.status !== 'completed' &&
    order.supplierStatus !== 'successful' &&
    (order.supplierStatus === 'pending' ||
      order.supplierStatus === 'processing' ||
      order.supplierStatus === 'failed')
  );
}

export function getUnsafeFulfillmentBlockReason(
  order: Pick<AdminRefundOrderView, 'paymentStatus' | 'refundedAmountUsd'>
) {
  if (!isRefundInformationAvailable(order)) {
    return REFUND_INFO_UNAVAILABLE_MESSAGE;
  }
  if (!hasRecordedRefund(order)) {
    return null;
  }
  return 'Fulfillment and live retry are disabled because a refund has been recorded.';
}

function parseRefundAmount(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

/**
 * Distinguishes an explicit zero refund from missing or invalid refund information.
 * Missing keys, null/undefined, empty strings, non-finite, and negative values become `null`.
 */
export function normalizeAdminOrderRefundFields(raw: Record<string, unknown>) {
  const hasRefundAmountKey = Object.prototype.hasOwnProperty.call(raw, 'refundedAmountUsd');
  const refundedAmountUsd = hasRefundAmountKey ? parseRefundAmount(raw.refundedAmountUsd) : null;
  const refundConflict =
    typeof raw.refundConflict === 'string'
      ? raw.refundConflict
      : raw.refundConflict == null
        ? null
        : null;

  return {
    refundedAmountUsd,
    refundConflict,
  };
}
