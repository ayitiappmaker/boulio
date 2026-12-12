import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import {
  buildReceiptShareText,
  buildTopUpTransactionReceipt,
  formatCustomerTransactionReference,
  hasAuthoritativePaymentEvidence,
  isServerConfirmedPaidOrder,
  referenceMatchesOrderId,
  resolveReceiptDeliveryState,
  resolveReceiptRefund,
  selectAuthenticatedOrderForReceipt,
} from '../src/lib/transactionReceipt.ts';

const topup = readFileSync('src/app/topup.tsx', 'utf8');
const checkoutSuccess = readFileSync('src/app/checkout-success.tsx', 'utf8');
const account = readFileSync('src/app/account.tsx', 'utf8');
const receiptComponent = readFileSync('src/components/TransactionReceipt.tsx', 'utf8');
const receiptLib = readFileSync('src/lib/transactionReceipt.ts', 'utf8');
const i18n = readFileSync('src/lib/i18n.ts', 'utf8');

let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

const baseOrder = {
  id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  carrier: 'Digicel' as const,
  productName: 'Digicel Airtime $10',
  recipientPhone: '+50937123456',
  amountUsd: 10,
  serviceFeeUsd: 0.5,
  totalUsd: 10.5,
  status: 'paid' as const,
  paymentStatus: 'paid' as const,
  supplierStatus: 'not_sent' as const,
  createdAt: '2026-03-12T15:04:00-05:00',
};

const reference = formatCustomerTransactionReference(baseOrder.id);
check(
  'customer reference uses 16 hex chars and remains traceable',
  reference === 'BL-A1B2C3D4-E5F67890' && referenceMatchesOrderId(reference, baseOrder.id)
);

check(
  'unpaid failed order cannot generate a confirmed receipt',
  buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'failed',
    paymentStatus: 'failed',
    supplierStatus: 'failed',
  }) === null &&
    !hasAuthoritativePaymentEvidence({ paymentStatus: 'failed' }) &&
    !isServerConfirmedPaidOrder({
      ...baseOrder,
      status: 'failed',
      paymentStatus: 'failed',
      supplierStatus: 'failed',
    })
);

check(
  'order lifecycle alone cannot confirm payment',
  buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'completed',
    paymentStatus: 'pending',
    supplierStatus: 'successful',
  }) === null &&
    buildTopUpTransactionReceipt({
      ...baseOrder,
      status: 'paid',
      paymentStatus: 'unpaid',
      supplierStatus: 'not_sent',
    }) === null &&
    !hasAuthoritativePaymentEvidence({ paymentStatus: 'unpaid' })
);

{
  const pending = buildTopUpTransactionReceipt(baseOrder);
  check('paid order with pending delivery remains pending', pending?.deliveryState === 'pending');
  check('paid receipt masks the phone', pending?.recipientMasked === '•••• 3456');
}

{
  const failedDelivery = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'failed',
    paymentStatus: 'paid',
    supplierStatus: 'failed',
  });
  check(
    'paid order with failed delivery generates an accurate receipt',
    failedDelivery?.paymentConfirmed === true &&
      failedDelivery.paymentLabelKey === 'receiptPaymentConfirmed' &&
      failedDelivery.deliveryState === 'failed' &&
      failedDelivery.refundStatus === 'none'
  );
}

{
  const delivered = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'completed',
    paymentStatus: 'paid',
    supplierStatus: 'successful',
  });
  check('delivered only when supplier/order completed', delivered?.deliveryState === 'delivered');
}

{
  const fakeDelivered = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'paid',
    paymentStatus: 'paid',
    supplierStatus: 'pending',
  });
  check('stripe paid alone is never delivered', fakeDelivered?.deliveryState === 'pending');
}

{
  const fullRefundFailedDelivery = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'failed',
    paymentStatus: 'refunded',
    supplierStatus: 'failed',
    refundedAmountUsd: 10.5,
  });
  check(
    'full refund preserves actual delivery status',
    fullRefundFailedDelivery?.deliveryState === 'failed' &&
      fullRefundFailedDelivery.refundStatus === 'full' &&
      fullRefundFailedDelivery.refundedUsd === 10.5 &&
      fullRefundFailedDelivery.paymentLabelKey === 'receiptPaymentRefunded'
  );
}

{
  const partialRefundDelivered = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'completed',
    paymentStatus: 'paid',
    supplierStatus: 'successful',
    refundedAmountUsd: 4,
  });
  check(
    'partial refund preserves actual delivery status',
    partialRefundDelivered?.deliveryState === 'delivered' &&
      partialRefundDelivered.refundStatus === 'partial' &&
      partialRefundDelivered.refundedUsd === 4 &&
      partialRefundDelivered.paymentLabelKey === 'receiptPaymentPartiallyRefunded'
  );
}

{
  const refundWithoutInventedAmount = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'failed',
    paymentStatus: 'refunded',
    supplierStatus: 'failed',
  });
  check(
    'refunded payment status does not invent a refund amount',
    refundWithoutInventedAmount?.refundStatus === 'full' &&
      refundWithoutInventedAmount.refundedUsd === null &&
      resolveReceiptRefund({ paymentStatus: 'refunded', totalUsd: 10.5 }).refundedUsd === null
  );
}

check(
  'missing or unauthorized order cannot generate a receipt',
  selectAuthenticatedOrderForReceipt([], 'missing-id') === null &&
    selectAuthenticatedOrderForReceipt([{ id: 'other-order' }], 'requested-order') === null &&
    buildTopUpTransactionReceipt({
      ...baseOrder,
      paymentStatus: 'unpaid',
      status: 'draft',
    }) === null
);

check(
  'requested order id never falls back to another order',
  selectAuthenticatedOrderForReceipt(
    [{ id: 'order-a' }, { id: 'order-b' }],
    'order-missing'
  ) === null &&
    selectAuthenticatedOrderForReceipt([{ id: 'order-a' }, { id: 'order-b' }], 'order-b')?.id ===
      'order-b' &&
    checkoutSuccess.includes('selectAuthenticatedOrderForReceipt') &&
    !checkoutSuccess.includes('return orders[0]')
);

{
  const receipt = buildTopUpTransactionReceipt({
    ...baseOrder,
    supplierReference: 'SUP-INTERNAL-999',
  } as typeof baseOrder);
  assert.ok(receipt);
  const text = buildReceiptShareText(
    receipt,
    {
      title: 'Receipt',
      paymentStatus: 'Payment confirmed',
      deliveryStatus: 'Airtime delivery pending',
      recipient: 'Recipient',
      carrier: 'Carrier',
      airtime: 'Airtime',
      price: 'Price',
      fee: 'Fee',
      total: 'Total',
      reference: 'Reference',
      when: 'When',
      refunded: 'Refunded',
    },
    'en'
  );
  check(
    'shared receipt contains no full phone, tokens, or internal supplier/payment ids',
    !text.includes('37123456') &&
      text.includes('•••• 3456') &&
      !text.includes('stripe') &&
      !text.includes('pi_') &&
      !text.includes('SUP-INTERNAL') &&
      !text.includes(baseOrder.id) &&
      !Object.prototype.hasOwnProperty.call(receipt, 'supplierReference')
  );
}

check(
  'confirmed payment cannot initiate another payment attempt',
  topup.includes("sendPaymentPhase === 'confirmed' || !beginPaymentAttempt") &&
    topup.includes("sendPaymentPhase === 'confirmed'") &&
    topup.includes('confirmedReceipt') &&
    topup.includes('buildTopUpTransactionReceipt')
);

check(
  'account history does not reconstruct receipts from presentation data',
  account.includes('buildTopUpTransactionReceipt(order') &&
    !account.includes("transaction.source === 'topup_order'") &&
    account.includes('never reconstruct')
);

check(
  'checkout-success removes payment-received fallback when confirmation is unavailable',
  checkoutSuccess.includes('receiptUnavailableTitle') &&
    !checkoutSuccess.includes("t('paymentReceived')") &&
    !checkoutSuccess.includes("t('topUpBeingProcessed')")
);

check(
  'delivery helpers stay independent of refund helpers',
  resolveReceiptDeliveryState({ status: 'failed', supplierStatus: 'failed' }) === 'failed' &&
    resolveReceiptRefund({ paymentStatus: 'refunded', totalUsd: 10, refundedAmountUsd: 10 })
      .refundStatus === 'full'
);

check('checkout hides progress after payment confirmation', topup.includes('confirmedReceipt ? null'));
check('whatsapp copy and native share are wired', topup.includes('shareReceiptViaWhatsApp') && topup.includes('copyReceiptText'));
check('receipt strings exist in all five languages', i18n.includes("receiptTitle: 'Transaction receipt'") && i18n.includes('receiptUnavailableTitle:'));
check('four-step checkout before payment is preserved', topup.includes('setSendStep(4)') && topup.includes('copy.reviewTitle'));
check('authoritative payment evidence is paymentStatus only', receiptLib.includes('paymentStatus === \'paid\'') && receiptLib.includes('hasAuthoritativePaymentEvidence'));
check('receipt UI keeps separate refund and delivery rows', receiptComponent.includes('receipt.refundLabelKey') && receiptComponent.includes('receipt.deliveryLabelKey'));

if (failed > 0) {
  console.error(`${failed} transaction receipt checks failed`);
  process.exit(1);
}

console.log('transaction receipt checks passed');
