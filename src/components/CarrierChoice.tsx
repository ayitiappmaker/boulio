import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, Fonts, Layout, Radius, Spacing } from '@/constants/theme';

type CarrierChoiceProps<T extends string> = {
  value: T | null;
  options: readonly T[];
  onChange: (value: T) => void;
  renderLabel?: (value: T) => string;
};

export function CarrierChoice<T extends string>({
  value,
  options,
  onChange,
  renderLabel,
}: CarrierChoiceProps<T>) {
  return (
    <View style={styles.row}>
      {options.map((option) => {
        const selected = option === value;
        const label = renderLabel ? renderLabel(option) : option;
        const color = carrierColor(option);
        return (
          <Pressable
            key={option}
            accessibilityRole="radio"
            accessibilityLabel={label}
            accessibilityState={{ checked: selected }}
            aria-checked={selected}
            onPress={() => onChange(option)}
            style={[styles.card, { borderColor: color }, selected && styles.selectedCard]}>
            <Text style={[styles.label, { color }]}>{label}</Text>
            <View style={[styles.indicator, { borderColor: color }, selected && { backgroundColor: color }]}>
              <Text
                accessibilityElementsHidden
                importantForAccessibility="no"
                style={[styles.indicatorMark, selected ? styles.indicatorMarkSelected : styles.indicatorMarkReserved]}>
                ✓
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function carrierColor(option: string) {
  if (option === 'Digicel') {
    return Colors.light.digicel;
  }
  if (option === 'Natcom') {
    return Colors.light.natcom;
  }
  return Colors.light.primary;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: Spacing.sm,
  },
  card: {
    flex: 1,
    minWidth: 0,
    minHeight: Layout.minTouchTarget,
    borderRadius: Radius.md,
    borderWidth: 1.5,
    backgroundColor: Colors.light.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.sm,
    gap: Spacing.xs,
  },
  selectedCard: {
    borderWidth: 3,
  },
  label: {
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
    textAlign: 'center',
  },
  indicator: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.surface,
  },
  indicatorMark: {
    fontFamily: Fonts.semiBold,
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  indicatorMarkSelected: {
    color: '#FFFFFF',
    opacity: 1,
  },
  indicatorMarkReserved: {
    opacity: 0,
  },
});
