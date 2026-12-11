import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, Fonts, Radius, Spacing } from '@/constants/theme';
import { getRecipientReceivesLabel } from '@/lib/topupProductDisplay';
import type { TopUpProduct } from '@/lib/types';

type TopUpAmountCardProps = {
  product: TopUpProduct;
  selected?: boolean;
  fullWidth?: boolean;
  labels?: {
    recipientReceives: string;
    price: string;
    airtime: string;
    data: string;
    selected: string;
    youPay: string;
    fee: string;
  };
  onPress: () => void;
};

export function TopUpAmountCard({
  product,
  selected,
  fullWidth,
  labels = {
    recipientReceives: 'Recipient receives',
    price: 'Price',
    airtime: 'Mobile credit',
    data: 'Data bundle',
    selected: 'Selected',
    youPay: 'You pay',
    fee: 'fee',
  },
  onPress,
}: TopUpAmountCardProps) {
  const isAirtime = product.productType === 'airtime';
  const total = product.totalUsd;
  const recipientReceivesLabel = getRecipientReceivesLabel(product);
  const recipientBenefit = recipientReceivesLabel === 'shown after confirmation'
    ? product.name
    : recipientReceivesLabel;

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={`${product.carrier}. ${recipientBenefit}. ${labels.price}: ${formatCurrency(total)}`}
      accessibilityState={{ checked: Boolean(selected) }}
      aria-checked={Boolean(selected)}
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        (!isAirtime || fullWidth) && styles.bundleCard,
        selected && styles.selectedCard,
        pressed && styles.pressedCard,
      ]}>
      <View style={styles.visualRow}>
        <View style={[styles.carrierMark, selected && styles.selectedCarrierMark]}>
          <Text style={[styles.carrierMarkText, selected && styles.selectedText]}>
            {product.carrier === 'Digicel' ? 'D' : 'N'}
          </Text>
        </View>

        <View style={styles.productMark}>
          <Text style={styles.productMarkText}>
            {isAirtime ? '$' : 'GB'}
          </Text>
        </View>
      </View>

      <View style={styles.copyBlock}>
        {!isAirtime ? <Text style={[styles.detail, selected && styles.selectedText]}>{product.carrier}</Text> : null}
        <Text style={[styles.detail, selected && styles.selectedText]}>{labels.recipientReceives}</Text>
        <Text style={[styles.productName, selected && styles.selectedText]}>
          {recipientBenefit}
        </Text>

        <View style={styles.metaRow}>
          <View>
            <Text style={[styles.total, selected && styles.selectedText]}>{formatCurrency(total)}</Text>
            <Text style={[styles.detail, selected && styles.selectedText]}>{labels.price}</Text>
          </View>

          <Text style={[styles.tag, selected && styles.selectedTag]}>
            {isAirtime ? labels.airtime : labels.data}
          </Text>
        </View>
        <Text style={[styles.detail, selected && styles.selectedText]}>
          {`${labels.youPay}: ${formatCurrency(product.price)} + ${formatCurrency(product.serviceFee)} ${labels.fee}`}
        </Text>
      </View>

      <View
        accessibilityElementsHidden={!selected}
        importantForAccessibility={selected ? 'auto' : 'no-hide-descendants'}
        style={[styles.selectedBadge, !selected && styles.selectedBadgePlaceholder]}>
        <Text style={styles.selectedBadgeText}>{labels.selected}</Text>
      </View>
    </Pressable>
  );
}

function formatCurrency(value: number) {
  return `$${value.toFixed(2)}`;
}

const styles = StyleSheet.create({
  card: {
    flexGrow: 1,
    flexBasis: '48%',
    minWidth: '46%',
    minHeight: 148,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.md,
    gap: Spacing.sm,
    justifyContent: 'space-between',
    position: 'relative',
  },
  bundleCard: {
    flexBasis: '100%',
    minWidth: '100%',
    minHeight: 164,
  },
  detail: {
    fontFamily: Fonts.semiBold,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  selectedCard: {
    borderColor: Colors.light.gold,
    backgroundColor: Colors.light.primary,
  },
  pressedCard: {
    opacity: 0.94,
  },
  visualRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  carrierMark: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  carrierMarkText: {
    fontFamily: Fonts.extraBold,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '800',
    color: Colors.light.text,
  },
  selectedCarrierMark: {
    borderColor: 'rgba(255, 255, 255, 0.35)',
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
  },
  selectedText: {
    color: Colors.light.surface,
  },
  productMark: {
    minWidth: 48,
    height: 36,
    borderRadius: Radius.sm,
    backgroundColor: Colors.light.text,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.xs,
  },
  productMarkText: {
    fontFamily: Fonts.extraBold,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '800',
    color: Colors.light.surface,
  },
  copyBlock: {
    gap: Spacing.xs,
  },
  productName: {
    fontFamily: Fonts.bold,
    fontSize: 16,
    lineHeight: 24,
    fontWeight: '700',
    color: Colors.light.text,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  total: {
    fontFamily: Fonts.extraBold,
    fontSize: 18,
    lineHeight: 24,
    color: Colors.light.text,
    fontWeight: '800',
  },
  tag: {
    paddingHorizontal: Spacing.xs,
    paddingVertical: 3,
    borderRadius: Radius.sm,
    backgroundColor: Colors.light.surfaceAlt,
    color: Colors.light.textSecondary,
    fontFamily: Fonts.bold,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
    overflow: 'hidden',
  },
  selectedTag: {
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    color: '#FFFFFF',
  },
  selectedBadge: {
    alignSelf: 'flex-end',
    paddingHorizontal: Spacing.xs,
    paddingVertical: 3,
    borderRadius: Radius.sm,
    backgroundColor: Colors.light.surface,
  },
  selectedBadgePlaceholder: {
    opacity: 0,
  },
  selectedBadgeText: {
    color: Colors.light.primary,
    fontFamily: Fonts.bold,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
});
