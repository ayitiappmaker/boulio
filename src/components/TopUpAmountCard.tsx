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
  const recipientReceivesLabel = getRecipientReceivesLabel(product);
  const recipientBenefit = recipientReceivesLabel === 'shown after confirmation'
    ? product.name
    : recipientReceivesLabel;

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={`${product.carrier}. ${labels.recipientReceives}: ${recipientBenefit}. ${labels.price}: ${formatCurrency(product.totalUsd)}`}
      accessibilityState={{ checked: Boolean(selected) }}
      aria-checked={Boolean(selected)}
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        (!isAirtime || fullWidth) && styles.bundleCard,
        selected && styles.selectedCard,
        pressed && styles.pressedCard,
      ]}>
      <View style={styles.copy}>
        <Text style={styles.benefit}>{recipientBenefit}</Text>
        <Text style={styles.payment}>{`${formatCurrency(product.totalUsd)} USD`}</Text>
      </View>
      <View style={[styles.mark, selected && styles.markSelected]}>
        <Text
          accessibilityElementsHidden
          importantForAccessibility="no"
          style={[styles.markIcon, selected ? styles.markIconSelected : styles.markIconReserved]}>
          ✓
        </Text>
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
    minHeight: 76,
    borderRadius: Radius.md,
    borderWidth: 2,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  bundleCard: {
    flexBasis: '100%',
    minWidth: '100%',
  },
  selectedCard: {
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.primarySoft,
  },
  pressedCard: {
    opacity: 0.94,
  },
  copy: {
    flex: 1,
    gap: 2,
  },
  benefit: {
    fontFamily: Fonts.semiBold,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '600',
    color: Colors.light.text,
  },
  payment: {
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  mark: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: Colors.light.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.surface,
  },
  markSelected: {
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.primary,
  },
  markIcon: {
    fontFamily: Fonts.semiBold,
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  markIconSelected: {
    color: '#FFFFFF',
    opacity: 1,
  },
  markIconReserved: {
    opacity: 0,
  },
});
