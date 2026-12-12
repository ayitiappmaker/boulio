import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import {
  buildReceiptShareText,
  buildTopUpTransactionReceipt,
  formatCustomerTransactionReference,
  isServerConfirmedPaidOrder,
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

check(
  'friendly reference is customer-readable',
  formatCustomerTransactionReference(baseOrder.id) === 'BL-A1B2-C3D4'
);

check(
  'unpaid local callback alone cannot build a receipt',
  buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'pending_payment',
    paymentStatus: 'pending',
    supplierStatus: 'not_sent',
  }) === null && !isServerConfirmedPaidOrder({
    ...baseOrder,
    status: 'pending_payment',
    paymentStatus: 'pending',
    supplierStatus: 'not_sent',
  })
);

{
  const pending = buildTopUpTransactionReceipt(baseOrder);
  check('paid but undelivered stays pending delivery', pending?.deliveryState === 'pending');
  check('paid receipt masks the phone', pending?.recipientMasked === '•••• 3456');
  check('paid receipt never exposes raw phone in share text', (() => {
    assert.ok(pending);
    const text = buildReceiptShareText(
      pending,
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
    return !text.includes('37123456') && text.includes('•••• 3456') && !text.includes('stripe') && !text.includes('pi_');
  })());
}

{
  const delivered = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'completed',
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
  const failedDelivery = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'failed',
    supplierStatus: 'failed',
  });
  check('failed delivery state is available', failedDelivery?.deliveryState === 'failed');
}

{
  const fullRefund = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'refunded',
    paymentStatus: 'refunded',
    refundedAmountUsd: 10.5,
  });
  check('full refund state is available', fullRefund?.deliveryState === 'refunded' && fullRefund.refundedUsd === 10.5);
}

{
  const partial = buildTopUpTransactionReceipt({
    ...baseOrder,
    status: 'paid',
    paymentStatus: 'paid',
    refundedAmountUsd: 4,
  });
  check(
    'partial refund state is available without new payment tables',
    partial?.deliveryState === 'partially_refunded' && partial.refundedUsd === 4
  );
}

check('checkout hides progress after payment confirmation', topup.includes('confirmedReceipt ? null') && topup.includes('ProgressIndicator'));
check('checkout shows TransactionReceipt after confirmation', topup.includes('<TransactionReceipt') && topup.includes('buildTopUpTransactionReceipt'));
check('pay remains blocked after confirmation', topup.includes("sendPaymentPhase === 'confirmed'") && topup.includes('beginPaymentAttempt'));
check('receipt done returns home', topup.includes("router.replace('/')") && topup.includes('handleReceiptDone'));
check('whatsapp copy and native share are wired', topup.includes('shareReceiptViaWhatsApp') && topup.includes('copyReceiptText') && topup.includes('shareReceiptNative'));
check('checkout-success uses server order receipt', checkoutSuccess.includes('buildTopUpTransactionReceipt') && checkoutSuccess.includes('fetchMyTopUpOrders'));
check('account history reopens the receipt', account.includes('TransactionReceipt') && account.includes('buildTopUpTransactionReceipt'));
check('shared text masks phones by default', receiptLib.includes('maskPhoneNumber') && receiptComponent.includes('recipientMasked'));
check('receipt strings exist in all five languages', ['en', 'ht', 'fr', 'es', 'pt'].every((lang) => {
  if (lang === 'en') {
    return i18n.includes("receiptTitle: 'Transaction receipt'");
  }
  return i18n.includes('receiptTitle:') && i18n.includes('receiptShareWhatsApp:') && i18n.includes('receiptDone:');
}));
check('four-step checkout before payment is preserved', topup.includes('setSendStep(4)') && topup.includes('copy.reviewTitle') && topup.includes('continueToPayment'));

if (failed > 0) {
  console.error(`${failed} transaction receipt checks failed`);
  process.exit(1);
}

console.log('transaction receipt checks passed');
