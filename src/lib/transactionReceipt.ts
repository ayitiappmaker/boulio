import { maskPhoneNumber } from '@/lib/maskPhoneNumber';
import { formatServiceTotal } from '@/lib/paymentFlow';
import {
  calendarDate,
  formatTransactionClock,
  summarizeTopUpOrder,
} from '@/lib/customerTransactionStatus';
import type { TopUpOrderRecord } from '@/lib/topupOrders';

export type ReceiptDeliveryState =
  | 'pending'
  | 'delivered'
  | 'failed'
  | 'refunded'
  | 'partially_refunded';

export type TransactionReceiptModel = {
  orderId: string;
  reference: string;
  brand: 'Boulio';
  paymentConfirmed: boolean;
  paymentLabelKey:
    | 'receiptPaymentConfirmed'
    | 'receiptPaymentRefunded'
    | 'receiptPaymentPartiallyRefunded'
    | 'receiptPaymentPending';
  deliveryState: ReceiptDeliveryState;
  deliveryLabelKey:
    | 'receiptDeliveryPending'
    | 'receiptDeliveryDelivered'
    | 'receiptDeliveryFailed'
    | 'receiptDeliveryRefunded'
    | 'receiptDeliveryPartiallyRefunded';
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

export function formatCustomerTransactionReference(orderId: string) {
  const compact = orderId.replace(/-/g, '').toUpperCase();
  return `BL-${compact.slice(0, 4)}-${compact.slice(4, 8)}`;
}

export function isServerConfirmedPaidOrder(order: ReceiptOrderInput) {
  return (
    order.paymentStatus === 'paid' ||
    order.paymentStatus === 'refunded' ||
    order.status === 'paid' ||
    order.status === 'processing' ||
    order.status === 'completed' ||
    order.status === 'failed' ||
    order.status === 'refunded'
  );
}

export function buildTopUpTransactionReceipt(
  order: ReceiptOrderInput,
  options?: { airtimeLabel?: string | null }
): TransactionReceiptModel | null {
  if (!isServerConfirmedPaidOrder(order)) {
    return null;
  }

  const summary = summarizeTopUpOrder({
    status: order.status,
    paymentStatus: order.paymentStatus,
    supplierStatus: order.supplierStatus,
  });

  const refundedUsd =
    typeof order.refundedAmountUsd === 'number' && Number.isFinite(order.refundedAmountUsd) && order.refundedAmountUsd > 0
      ? order.refundedAmountUsd
      : order.paymentStatus === 'refunded' || order.status === 'refunded'
        ? order.totalUsd
        : null;

  const fullyRefunded =
    order.paymentStatus === 'refunded' ||
    order.status === 'refunded' ||
    (refundedUsd != null && refundedUsd >= order.totalUsd - 0.001);
  const partiallyRefunded =
    !fullyRefunded && refundedUsd != null && refundedUsd > 0;

  let deliveryState: ReceiptDeliveryState = 'pending';
  let deliveryLabelKey: TransactionReceiptModel['deliveryLabelKey'] = 'receiptDeliveryPending';
  let paymentLabelKey: TransactionReceiptModel['paymentLabelKey'] = 'receiptPaymentConfirmed';

  if (fullyRefunded) {
    deliveryState = 'refunded';
    deliveryLabelKey = 'receiptDeliveryRefunded';
    paymentLabelKey = 'receiptPaymentRefunded';
  } else if (partiallyRefunded) {
    deliveryState = 'partially_refunded';
    deliveryLabelKey = 'receiptDeliveryPartiallyRefunded';
    paymentLabelKey = 'receiptPaymentPartiallyRefunded';
  } else if (
    // Delivery only from supplier/order completion — never from Stripe alone.
    (order.status === 'completed' || order.supplierStatus === 'successful') &&
    summary.delivery === 'successful'
  ) {
    deliveryState = 'delivered';
    deliveryLabelKey = 'receiptDeliveryDelivered';
  } else if (order.status === 'failed' || order.supplierStatus === 'failed' || summary.delivery === 'failed') {
    deliveryState = 'failed';
    deliveryLabelKey = 'receiptDeliveryFailed';
  } else if (summary.payment === 'pending') {
    paymentLabelKey = 'receiptPaymentPending';
  }

  return {
    orderId: order.id,
    reference: formatCustomerTransactionReference(order.id),
    brand: 'Boulio',
    paymentConfirmed: true,
    paymentLabelKey,
    deliveryState,
    deliveryLabelKey,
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
  },
  locale: string
) {
  const when = `${calendarDate(receipt.createdAt)} · ${formatTransactionClock(receipt.createdAt, locale)}`;
  const lines = [
    `${receipt.brand} — ${labels.title}`,
    `${labels.paymentStatus}`,
    `${labels.deliveryStatus}`,
    `${labels.total}: ${formatServiceTotal(receipt.totalUsd)}`,
  ];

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
