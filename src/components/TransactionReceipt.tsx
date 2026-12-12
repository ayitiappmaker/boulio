import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { PrimaryButton } from '@/components/PrimaryButton';
import { Colors, Fonts, Radius, Spacing } from '@/constants/theme';
import {
  calendarDate,
  formatTransactionClock,
  formatUsd,
} from '@/lib/customerTransactionStatus';
import type { LanguageCode } from '@/lib/i18n';
import { t } from '@/lib/i18n';
import type { TransactionReceiptModel } from '@/lib/transactionReceipt';

type TransactionReceiptProps = {
  receipt: TransactionReceiptModel;
  language: LanguageCode;
  shareMessage?: string | null;
  shareBusy?: boolean;
  onShareWhatsApp?: () => void;
  onShareNative?: () => void;
  onCopy?: () => void;
  onDone?: () => void;
  showActions?: boolean;
};

export function TransactionReceipt({
  receipt,
  language,
  shareMessage,
  shareBusy,
  onShareWhatsApp,
  onShareNative,
  onCopy,
  onDone,
  showActions = true,
}: TransactionReceiptProps) {
  const locale = language === 'ht' ? 'ht-HT' : language;
  const when = `${calendarDate(receipt.createdAt)} · ${formatTransactionClock(receipt.createdAt, locale)}`;

  const rows: Array<{ label: string; value: string; strong?: boolean }> = [
    { label: t('accountPaymentStatus'), value: t(receipt.paymentLabelKey) },
    { label: t('accountDeliveryStatus'), value: t(receipt.deliveryLabelKey) },
  ];

  if (receipt.refundLabelKey) {
    rows.push({ label: t('receiptRefundStatus'), value: t(receipt.refundLabelKey) });
  }

  rows.push(
    { label: t('accountRecipientNumber'), value: receipt.recipientMasked },
    { label: t('carrier'), value: receipt.carrier },
    { label: t('receiptAirtimeAmount'), value: receipt.airtimeLabel },
    { label: t('receiptOriginalPrice'), value: formatUsd(receipt.amountUsd) },
    { label: t('serviceFee'), value: formatUsd(receipt.serviceFeeUsd) },
    { label: t('totalPaid'), value: formatUsd(receipt.totalUsd), strong: true }
  );

  if (receipt.refundedUsd != null) {
    rows.push({
      label: t('receiptRefundAmount'),
      value: formatUsd(receipt.refundedUsd),
      strong: true,
    });
  }

  rows.push(
    { label: t('accountTransactionWhen'), value: when },
    { label: t('accountTransactionReference'), value: receipt.reference }
  );

  const refundedVisual = receipt.refundStatus !== 'none';

  return (
    <View style={styles.root}>
      <View style={styles.hero}>
        <View
          style={[
            styles.iconWrap,
            receipt.deliveryState === 'failed' ? styles.iconWrapWarn : null,
            refundedVisual ? styles.iconWrapMuted : null,
          ]}>
          <ReceiptIcon receipt={receipt} />
        </View>
        <Text style={styles.brand}>{receipt.brand}</Text>
        <Text style={styles.confirmation}>{t(receipt.paymentLabelKey)}</Text>
        <Text style={styles.amount}>{receipt.amountPaidLabel}</Text>
        <Text style={styles.delivery}>{t(receipt.deliveryLabelKey)}</Text>
        {receipt.refundLabelKey ? (
          <Text style={styles.delivery}>{t(receipt.refundLabelKey)}</Text>
        ) : null}
      </View>

      <View style={styles.card}>
        {rows.map((row) => (
          <View key={row.label} style={styles.row}>
            <Text style={styles.label}>{row.label}</Text>
            <Text selectable style={[styles.value, row.strong ? styles.valueStrong : null]}>
              {row.value}
            </Text>
          </View>
        ))}
      </View>

      {showActions ? (
        <View style={styles.actions}>
          {onShareWhatsApp ? (
            <PrimaryButton
              label={t('receiptShareWhatsApp')}
              onPress={onShareWhatsApp}
              disabled={shareBusy}
            />
          ) : null}
          {onShareNative ? (
            <PrimaryButton
              label={t('receiptShare')}
              onPress={onShareNative}
              variant="secondary"
              disabled={shareBusy}
            />
          ) : null}
          {onCopy ? (
            <Pressable
              accessibilityRole="button"
              disabled={shareBusy}
              onPress={onCopy}
              style={styles.copyButton}>
              <Text style={styles.copyText}>{t('receiptCopy')}</Text>
            </Pressable>
          ) : null}
          {shareMessage ? <Text style={styles.shareNote}>{shareMessage}</Text> : null}
          {onDone ? <PrimaryButton label={t('receiptDone')} onPress={onDone} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function ReceiptIcon({ receipt }: { receipt: TransactionReceiptModel }) {
  const refundedVisual = receipt.refundStatus !== 'none';
  const tint =
    receipt.deliveryState === 'failed' && !refundedVisual
      ? Colors.light.accentRed
      : refundedVisual
        ? Colors.light.muted
        : Colors.light.primary;
  const name = refundedVisual
    ? ({ ios: 'arrow.uturn.backward.circle.fill', android: 'undo', web: 'undo' } as const)
    : receipt.deliveryState === 'failed'
      ? ({ ios: 'xmark.circle.fill', android: 'cancel', web: 'cancel' } as const)
      : ({ ios: 'checkmark.circle.fill', android: 'check_circle', web: 'check_circle' } as const);

  return <SymbolView name={name} size={42} tintColor={tint} />;
}

const styles = StyleSheet.create({
  root: {
    gap: Spacing.md,
  },
  hero: {
    alignItems: 'center',
    gap: Spacing.xs,
    paddingVertical: Spacing.md,
  },
  iconWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.primarySoft,
    marginBottom: Spacing.xs,
  },
  iconWrapWarn: {
    backgroundColor: '#FEE2E2',
  },
  iconWrapMuted: {
    backgroundColor: Colors.light.surfaceMuted,
  },
  brand: {
    fontFamily: Fonts.bold,
    fontSize: 22,
    lineHeight: 28,
    color: Colors.light.primary,
    fontWeight: '700',
  },
  confirmation: {
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    lineHeight: 22,
    color: Colors.light.text,
    fontWeight: '600',
    textAlign: 'center',
  },
  amount: {
    fontFamily: Fonts.bold,
    fontSize: 34,
    lineHeight: 40,
    color: Colors.light.primary,
    fontWeight: '700',
  },
  delivery: {
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.muted,
    textAlign: 'center',
  },
  card: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    gap: Spacing.xs,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.light.border,
  },
  label: {
    flexShrink: 1,
    fontFamily: Fonts.semiBold,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.muted,
    fontWeight: '600',
  },
  value: {
    flexShrink: 1,
    maxWidth: '58%',
    fontFamily: Fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.text,
    textAlign: 'right',
  },
  valueStrong: {
    fontFamily: Fonts.bold,
    fontWeight: '700',
    color: Colors.light.primary,
  },
  actions: {
    gap: Spacing.sm,
    paddingTop: Spacing.xs,
  },
  copyButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.md,
  },
  copyText: {
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    lineHeight: 20,
    color: Colors.light.primary,
    fontWeight: '600',
  },
  shareNote: {
    fontFamily: Fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.muted,
    textAlign: 'center',
  },
});
