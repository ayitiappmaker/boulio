import * as Clipboard from 'expo-clipboard';
import { Linking, Share } from 'react-native';

import { trackAnalyticsEvent } from '@/lib/analytics';
import type { LanguageCode } from '@/lib/i18n';
import { t } from '@/lib/i18n';
import {
  buildReceiptShareText,
  type TransactionReceiptModel,
  whatsappShareUrl,
} from '@/lib/transactionReceipt';

export function receiptShareLabels(receipt: TransactionReceiptModel) {
  return {
    title: t('receiptTitle'),
    paymentStatus: t(receipt.paymentLabelKey),
    deliveryStatus: t(receipt.deliveryLabelKey),
    refundStatus: receipt.refundLabelKey ? t(receipt.refundLabelKey) : null,
    recipient: t('accountRecipientNumber'),
    carrier: t('carrier'),
    airtime: t('receiptAirtimeAmount'),
    price: t('receiptOriginalPrice'),
    fee: t('serviceFee'),
    total: t('totalPaid'),
    reference: t('accountTransactionReference'),
    when: t('accountTransactionWhen'),
    refunded: t('receiptRefundAmount'),
  };
}

export function getReceiptShareMessage(receipt: TransactionReceiptModel, language: LanguageCode) {
  const locale = language === 'ht' ? 'ht-HT' : language;
  return buildReceiptShareText(receipt, receiptShareLabels(receipt), locale);
}

export async function shareReceiptViaWhatsApp(receipt: TransactionReceiptModel, language: LanguageCode) {
  const message = getReceiptShareMessage(receipt, language);
  const url = whatsappShareUrl(message);
  if (await Linking.canOpenURL(url)) {
    await Linking.openURL(url);
    trackAnalyticsEvent('receipt_shared', { method: 'whatsapp' });
    return 'whatsapp' as const;
  }
  return shareReceiptNative(receipt, language);
}

export async function shareReceiptNative(receipt: TransactionReceiptModel, language: LanguageCode) {
  const message = getReceiptShareMessage(receipt, language);
  const result = await Share.share({ message });
  if (result.action === Share.sharedAction) {
    trackAnalyticsEvent('receipt_shared', { method: 'native_share' });
    return 'shared' as const;
  }
  return 'dismissed' as const;
}

export async function copyReceiptText(receipt: TransactionReceiptModel, language: LanguageCode) {
  const message = getReceiptShareMessage(receipt, language);
  await Clipboard.setStringAsync(message);
  trackAnalyticsEvent('receipt_shared', { method: 'copy_text' });
  return message;
}
