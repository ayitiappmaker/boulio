import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, Fonts, Radius, Spacing } from '@/constants/theme';

type ChipSelectorProps<T extends string> = {
  value: T | null;
  options: readonly T[];
  onChange: (value: T) => void;
  renderLabel?: (value: T) => string;
};

export function ChipSelector<T extends string>({
  value,
  options,
  onChange,
  renderLabel,
}: ChipSelectorProps<T>) {
  return (
    <View style={styles.row}>
      {options.map((option) => {
        const selected = option === value;
        return (
          <Pressable
            key={option}
            accessibilityRole="radio"
            accessibilityLabel={renderLabel ? renderLabel(option) : option}
            accessibilityState={{ checked: selected }}
            aria-checked={selected}
            onPress={() => onChange(option)}
            style={[styles.chip, selected && styles.selectedChip]}>
            <Text style={[styles.label, selected && styles.selectedLabel]}>
              {renderLabel ? renderLabel(option) : option}
            </Text>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no"
              style={[styles.check, selected ? styles.checkSelected : styles.checkReserved]}>
              ✓
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  chip: {
    paddingHorizontal: Spacing.md,
    paddingVertical: 12,
    minHeight: 48,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  selectedChip: {
    backgroundColor: Colors.light.primarySoft,
    borderColor: Colors.light.primary,
    borderWidth: 2,
  },
  check: {
    width: 16,
    fontFamily: Fonts.bold,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  checkSelected: {
    color: Colors.light.primary,
    opacity: 1,
  },
  checkReserved: {
    opacity: 0,
  },
  label: {
    color: Colors.light.text,
    fontFamily: Fonts.medium,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
  },
  selectedLabel: {
    color: Colors.light.primary,
    fontFamily: Fonts.semiBold,
    fontWeight: '600',
  },
});
