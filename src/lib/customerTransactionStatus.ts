import type { DataRequestRecord } from '@/lib/dataRequests';
import type { TopUpOrderRecord } from '@/lib/topupOrders';

export const ACCOUNT_TIME_ZONE = 'America/New_York';

export type TransactionCardStatus =
  | 'payment_pending'
  | 'payment_received'
  | 'payment_failed'
  | 'delivery_processing'
  | 'delivery_successful'
  | 'delivery_failed'
  | 'refunded'
  | 'cancelled'
  | 'expired';

export type TransactionFactStatus =
  | 'pending'
  | 'received'
  | 'failed'
  | 'refunded'
  | 'processing'
  | 'successful'
  | 'not_started'
  | 'cancelled'
  | 'expired';

export type CustomerTransactionStatus = {
  card: TransactionCardStatus;
  payment: TransactionFactStatus;
  delivery: TransactionFactStatus;
};

export type CustomerService = 'airtime' | 'data' | 'data_request';

export type CustomerTransaction = {
  id: string;
  source: 'topup_order' | 'data_request';
  service: CustomerService;
  carrier: string;
  recipientPhone: string;
  totalUsd: number;
  amountUsd: number;
  serviceFeeUsd: number;
  benefit: string;
  reference: string;
  createdAt: string;
  status: CustomerTransactionStatus;
};

export function summarizeTopUpOrder(
  order: Pick<TopUpOrderRecord, 'status' | 'paymentStatus' | 'supplierStatus' | 'refundedAmountUsd' | 'totalUsd'>
): CustomerTransactionStatus {
  const deliveryFromSupplier = (): TransactionFactStatus => {
    if (order.supplierStatus === 'successful' || order.status === 'completed') {
      return 'successful';
    }
    if (order.supplierStatus === 'failed' || order.status === 'failed') {
      return 'failed';
    }
    if (order.supplierStatus === 'pending' || order.supplierStatus === 'processing' || order.status === 'processing') {
      return 'processing';
    }
    return 'not_started';
  };

  if (order.paymentStatus === 'refunded' || (order.refundedAmountUsd ?? 0) > 0) {
    const fullyRefunded =
      order.paymentStatus === 'refunded' ||
      (order.refundedAmountUsd ?? 0) >= order.totalUsd - 0.001;
    return {
      card: 'refunded',
      payment: fullyRefunded ? 'refunded' : 'received',
      delivery: deliveryFromSupplier(),
    };
  }

  if (order.status === 'completed' || order.supplierStatus === 'successful') {
    return {
      card: 'delivery_successful',
      payment: paymentFact(order.paymentStatus),
      delivery: 'successful',
    };
  }

  if (order.status === 'failed' || order.supplierStatus === 'failed') {
    return {
      card: 'delivery_failed',
      payment: paymentFact(order.paymentStatus),
      delivery: 'failed',
    };
  }

  if (order.status === 'cancelled') {
    return {
      card: 'cancelled',
      payment: paymentFact(order.paymentStatus),
      delivery: 'cancelled',
    };
  }

  if (order.paymentStatus === 'failed') {
    return { card: 'payment_failed', payment: 'failed', delivery: 'not_started' };
  }

  if (order.paymentStatus !== 'paid' || order.status === 'pending_payment' || order.status === 'draft') {
    return { card: 'payment_pending', payment: 'pending', delivery: 'not_started' };
  }

  if (order.status === 'processing' || order.supplierStatus === 'pending' || order.supplierStatus === 'processing') {
    return { card: 'delivery_processing', payment: 'received', delivery: 'processing' };
  }

  return { card: 'payment_received', payment: 'received', delivery: 'not_started' };
}

export function summarizeDataRequest(
  request: Pick<
    DataRequestRecord,
    'publicStatus' | 'internalStatus' | 'paymentStatus' | 'fulfillmentStatus'
  >
): CustomerTransactionStatus {
  if (request.paymentStatus === 'refunded') {
    return { card: 'refunded', payment: 'refunded', delivery: 'refunded' };
  }

  if (
    request.publicStatus === 'completed' ||
    request.internalStatus === 'completed' ||
    request.fulfillmentStatus === 'successful'
  ) {
    return {
      card: 'delivery_successful',
      payment: paymentFact(request.paymentStatus),
      delivery: 'successful',
    };
  }

  if (request.internalStatus === 'failed' || request.fulfillmentStatus === 'failed') {
    return {
      card: 'delivery_failed',
      payment: paymentFact(request.paymentStatus),
      delivery: 'failed',
    };
  }

  if (request.publicStatus === 'expired') {
    return {
      card: 'expired',
      payment: paymentFact(request.paymentStatus),
      delivery: 'expired',
    };
  }

  if (request.publicStatus === 'cancelled' || request.internalStatus === 'cancelled') {
    return {
      card: 'cancelled',
      payment: paymentFact(request.paymentStatus),
      delivery: 'cancelled',
    };
  }

  if (request.paymentStatus === 'failed') {
    return { card: 'payment_failed', payment: 'failed', delivery: 'not_started' };
  }

  if (request.paymentStatus !== 'paid') {
    return { card: 'payment_pending', payment: 'pending', delivery: 'not_started' };
  }

  if (
    request.publicStatus === 'paid' ||
    request.internalStatus === 'processing' ||
    request.fulfillmentStatus === 'queued' ||
    request.fulfillmentStatus === 'processing'
  ) {
    return { card: 'delivery_processing', payment: 'received', delivery: 'processing' };
  }

  return { card: 'payment_received', payment: 'received', delivery: 'not_started' };
}

export function toCustomerTransactionFromOrder(order: TopUpOrderRecord): CustomerTransaction {
  return {
    id: `topup-${order.id}`,
    source: 'topup_order',
    service: order.productType === 'data' ? 'data' : 'airtime',
    carrier: order.carrier,
    recipientPhone: order.recipientPhone,
    totalUsd: order.totalUsd,
    amountUsd: order.amountUsd,
    serviceFeeUsd: order.serviceFeeUsd,
    benefit: order.productName,
    reference: order.id,
    createdAt: order.createdAt,
    status: summarizeTopUpOrder(order),
  };
}

export function toCustomerTransactionFromRequest(request: DataRequestRecord): CustomerTransaction {
  return {
    id: `request-${request.id}`,
    source: 'data_request',
    service: 'data_request',
    carrier: request.carrier,
    recipientPhone: request.recipientPhone,
    totalUsd: request.totalUsd,
    amountUsd: request.amountUsd,
    serviceFeeUsd: request.serviceFeeUsd,
    benefit: request.bundleLabel ?? request.productName,
    reference: request.requestCode || request.id,
    createdAt: request.createdAt,
    status: summarizeDataRequest(request),
  };
}

export function calendarDate(value: string | Date, timeZone = ACCOUNT_TIME_ZONE): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function shiftIsoDate(date: string, amount: number) {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + amount));
  return shifted.toISOString().slice(0, 10);
}

export type TransactionDateGroup = {
  key: string;
  kind: 'today' | 'yesterday' | 'date';
  items: CustomerTransaction[];
};

export function groupTransactionsByDate(
  transactions: CustomerTransaction[],
  now = new Date()
): TransactionDateGroup[] {
  const today = calendarDate(now);
  const yesterday = shiftIsoDate(today, -1);
  const groups: TransactionDateGroup[] = [];

  for (const transaction of [...transactions].sort((left, right) => right.createdAt.localeCompare(left.createdAt))) {
    const date = calendarDate(transaction.createdAt);
    const kind = date === today ? 'today' : date === yesterday ? 'yesterday' : 'date';
    const key = kind === 'date' ? date : kind;
    const current = groups.find((group) => group.key === key);
    if (current) {
      current.items.push(transaction);
    } else {
      groups.push({ key, kind, items: [transaction] });
    }
  }

  return groups;
}

export function formatTransactionClock(value: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: ACCOUNT_TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}

export function formatUsd(value: number) {
  return `$${value.toFixed(2)}`;
}

function paymentFact(
  paymentStatus: TopUpOrderRecord['paymentStatus'] | DataRequestRecord['paymentStatus']
): TransactionFactStatus {
  if (paymentStatus === 'refunded') return 'refunded';
  if (paymentStatus === 'failed') return 'failed';
  if (paymentStatus === 'paid') return 'received';
  return 'pending';
}

const EXAMPLE_PHONES = ['+509 0000 0001', '+509 0000 0002', '+509 0000 0003'];

export function designExampleTransactions(now = new Date()): CustomerTransaction[] {
  const today = calendarDate(now);
  const yesterday = shiftIsoDate(today, -1);
  const earlier = shiftIsoDate(today, -3);
  const examples: Array<Omit<CustomerTransaction, 'createdAt'> & { date: string; time: string }> = [
    {
      id: 'example-delivery-successful',
      source: 'topup_order',
      service: 'airtime',
      carrier: 'Digicel',
      recipientPhone: EXAMPLE_PHONES[0],
      totalUsd: 10,
      amountUsd: 10,
      serviceFeeUsd: 0,
      benefit: 'Digicel $10',
      reference: 'egzanp-1',
      date: today,
      time: '15:04',
      status: { card: 'delivery_successful', payment: 'received', delivery: 'successful' },
    },
    {
      id: 'example-payment-received',
      source: 'topup_order',
      service: 'data',
      carrier: 'Natcom',
      recipientPhone: EXAMPLE_PHONES[1],
      totalUsd: 5,
      amountUsd: 5,
      serviceFeeUsd: 0,
      benefit: 'Natcom 1GB',
      reference: 'egzanp-2',
      date: yesterday,
      time: '18:40',
      status: { card: 'payment_received', payment: 'received', delivery: 'not_started' },
    },
    {
      id: 'example-delivery-failed',
      source: 'topup_order',
      service: 'airtime',
      carrier: 'Digicel',
      recipientPhone: EXAMPLE_PHONES[2],
      totalUsd: 15,
      amountUsd: 15,
      serviceFeeUsd: 0,
      benefit: 'Digicel $15',
      reference: 'egzanp-3',
      date: earlier,
      time: '09:12',
      status: { card: 'delivery_failed', payment: 'received', delivery: 'failed' },
    },
    {
      id: 'example-refunded',
      source: 'topup_order',
      service: 'airtime',
      carrier: 'Natcom',
      recipientPhone: EXAMPLE_PHONES[1],
      totalUsd: 8,
      amountUsd: 7.5,
      serviceFeeUsd: 0.5,
      benefit: 'Natcom $7.50',
      reference: 'egzanp-4',
      date: earlier,
      time: '11:20',
      status: { card: 'refunded', payment: 'refunded', delivery: 'refunded' },
    },
  ];

  return examples.map(({ date, time, ...example }) => ({
    ...example,
    createdAt: `${date}T${time}:00-05:00`,
  }));
}
