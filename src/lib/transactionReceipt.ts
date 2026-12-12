import { maskPhoneNumber } from '@/lib/maskPhoneNumber';
import { formatServiceTotal } from '@/lib/paymentFlow';
import {
  calendarDate,
  formatTransactionClock,
} from '@/lib/customerTransactionStatus';
import type { TopUpOrderRecord } from '@/lib/topupOrders';

export type ReceiptDeliveryState = 'pending' | 'delivered' | 'failed';
export type ReceiptRefundStatus = 'none' | 'full' | 'partial';

export type TransactionReceiptModel = {
  orderId: string;
  reference: string;
  brand: 'Boulio';
  paymentConfirmed: boolean;
  paymentLabelKey:
    | 'receiptPaymentConfirmed'
    | 'receiptPaymentRefunded'
    | 'receiptPaymentPartiallyRefunded';
  deliveryState: ReceiptDeliveryState;
  deliveryLabelKey: 'receiptDeliveryPending' | 'receiptDeliveryDelivered' | 'receiptDeliveryFailed';
  refundStatus: ReceiptRefundStatus;
  refundLabelKey: 'receiptDeliveryRefunded' | 'receiptDeliveryPartiallyRefunded' | null;
  recipientMasked: string;
  carrier: string;
  airtimeLabel: string;
  amountUsd: number;
  serviceFeeUsd: number;
  totalUsd: number;
  refundedUsd: number | null;
  createdAt: string;
  amountPaidLabel: string;
  shareSafe: true;
};

export type ReceiptOrderInput = Pick<
  TopUpOrderRecord,
  | 'id'
  | 'carrier'
  | 'productName'
  | 'recipientPhone'
  | 'amountUsd'
  | 'serviceFeeUsd'
  | 'totalUsd'
  | 'status'
  | 'paymentStatus'
  | 'supplierStatus'
  | 'createdAt'
> & {
  refundedAmountUsd?: number | null;
};

/** Customer-facing reference: 16 hex chars from the order UUID for uniqueness + traceability. */
export function formatCustomerTransactionReference(orderId: string) {
  const compact = orderId.replace(/-/g, '').toUpperCase();
  if (compact.length < 16) {
    return `BL-${compact}`;
  }
  return `BL-${compact.slice(0, 8)}-${compact.slice(8, 16)}`;
}

export function referenceMatchesOrderId(reference: string, orderId: string) {
  const compact = orderId.replace(/-/g, '').toUpperCase();
  const expected = formatCustomerTransactionReference(orderId);
  return reference === expected && compact.startsWith(reference.replace(/^BL-/, '').replace(/-/g, ''));
}

/**
 * Confirmed receipts require server payment evidence only.
 * Order lifecycle status alone (paid/processing/completed/failed/refunded) is not enough.
 */
export function hasAuthoritativePaymentEvidence(order: Pick<ReceiptOrderInput, 'paymentStatus'>) {
  return order.paymentStatus === 'paid' || order.paymentStatus === 'refunded';
}

export function isServerConfirmedPaidOrder(order: ReceiptOrderInput) {
  return hasAuthoritativePaymentEvidence(order);
}

export function resolveReceiptDeliveryState(
  order: Pick<ReceiptOrderInput, 'status' | 'supplierStatus'>
): ReceiptDeliveryState {
  if (order.supplierStatus === 'successful' || order.status === 'completed') {
    return 'delivered';
  }
  if (order.supplierStatus === 'failed' || order.status === 'failed') {
    return 'failed';
  }
  return 'pending';
}

/**
 * Refund amount is only shown when the server provides refundedAmountUsd.
 * paymentStatus === 'refunded' marks a full refund without inventing a dollar amount.
 */
export function resolveReceiptRefund(
  order: Pick<ReceiptOrderInput, 'paymentStatus' | 'totalUsd' | 'refundedAmountUsd'>
): { refundStatus: ReceiptRefundStatus; refundedUsd: number | null } {
  const explicit =
    typeof order.refundedAmountUsd === 'number' &&
    Number.isFinite(order.refundedAmountUsd) &&
    order.refundedAmountUsd > 0
      ? order.refundedAmountUsd
      : null;

  if (explicit != null) {
    if (explicit >= order.totalUsd - 0.001) {
      return { refundStatus: 'full', refundedUsd: explicit };
    }
    return { refundStatus: 'partial', refundedUsd: explicit };
  }

  if (order.paymentStatus === 'refunded') {
    return { refundStatus: 'full', refundedUsd: null };
  }

  return { refundStatus: 'none', refundedUsd: null };
}

export function buildTopUpTransactionReceipt(
  order: ReceiptOrderInput,
  options?: { airtimeLabel?: string | null }
): TransactionReceiptModel | null {
  if (!hasAuthoritativePaymentEvidence(order)) {
    return null;
  }

  const deliveryState = resolveReceiptDeliveryState(order);
  const { refundStatus, refundedUsd } = resolveReceiptRefund(order);

  const deliveryLabelKey: TransactionReceiptModel['deliveryLabelKey'] =
    deliveryState === 'delivered'
      ? 'receiptDeliveryDelivered'
      : deliveryState === 'failed'
        ? 'receiptDeliveryFailed'
        : 'receiptDeliveryPending';

  let paymentLabelKey: TransactionReceiptModel['paymentLabelKey'] = 'receiptPaymentConfirmed';
  let refundLabelKey: TransactionReceiptModel['refundLabelKey'] = null;

  if (refundStatus === 'full') {
    paymentLabelKey = 'receiptPaymentRefunded';
    refundLabelKey = 'receiptDeliveryRefunded';
  } else if (refundStatus === 'partial') {
    paymentLabelKey = 'receiptPaymentPartiallyRefunded';
    refundLabelKey = 'receiptDeliveryPartiallyRefunded';
  }

  return {
    orderId: order.id,
    reference: formatCustomerTransactionReference(order.id),
    brand: 'Boulio',
    paymentConfirmed: true,
    paymentLabelKey,
    deliveryState,
    deliveryLabelKey,
    refundStatus,
    refundLabelKey,
    recipientMasked: maskPhoneNumber(order.recipientPhone),
    carrier: order.carrier,
    airtimeLabel: options?.airtimeLabel?.trim() || order.productName,
    amountUsd: order.amountUsd,
    serviceFeeUsd: order.serviceFeeUsd,
    totalUsd: order.totalUsd,
    refundedUsd,
    createdAt: order.createdAt,
    amountPaidLabel: formatServiceTotal(order.totalUsd),
    shareSafe: true,
  };
}

/** Pick an authenticated order for a receipt. Never substitute another order for a requested ID. */
export function selectAuthenticatedOrderForReceipt<T extends { id: string }>(
  orders: T[],
  preferredOrderId: string | null
): T | null {
  if (preferredOrderId) {
    return orders.find((order) => order.id === preferredOrderId) ?? null;
  }
  return null;
}

export function buildReceiptShareText(
  receipt: TransactionReceiptModel,
  labels: {
    title: string;
    paymentStatus: string;
    deliveryStatus: string;
    recipient: string;
    carrier: string;
    airtime: string;
    price: string;
    fee: string;
    total: string;
    reference: string;
    when: string;
    refunded: string;
    refundStatus?: string | null;
  },
  locale: string
) {
  const when = `${calendarDate(receipt.createdAt)} · ${formatTransactionClock(receipt.createdAt, locale)}`;
  const lines = [
    `${receipt.brand} — ${labels.title}`,
    `${labels.paymentStatus}`,
    `${labels.deliveryStatus}`,
  ];

  if (labels.refundStatus) {
    lines.push(labels.refundStatus);
  }

  lines.push(`${labels.total}: ${formatServiceTotal(receipt.totalUsd)}`);

  if (receipt.refundedUsd != null) {
    lines.push(`${labels.refunded}: ${formatServiceTotal(receipt.refundedUsd)}`);
  }

  lines.push(
    `${labels.recipient}: ${receipt.recipientMasked}`,
    `${labels.carrier}: ${receipt.carrier}`,
    `${labels.airtime}: ${receipt.airtimeLabel}`,
    `${labels.price}: ${formatServiceTotal(receipt.amountUsd)}`,
    `${labels.fee}: ${formatServiceTotal(receipt.serviceFeeUsd)}`,
    `${labels.reference}: ${receipt.reference}`,
    `${labels.when}: ${when}`
  );

  return lines.join('\n');
}

export function whatsappShareUrl(message: string) {
  return `whatsapp://send?text=${encodeURIComponent(message)}`;
}
