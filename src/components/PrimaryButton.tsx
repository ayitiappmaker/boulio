import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';

import { Colors, Fonts, Radius, Spacing } from '@/constants/theme';

type PrimaryButtonProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'secondary';
  style?: StyleProp<ViewStyle>;
};

export function PrimaryButton({ label, onPress, disabled, variant = 'primary', style }: PrimaryButtonProps) {
  const secondary = variant === 'secondary';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.secondary,
        disabled && styles.disabled,
        pressed && !disabled && (secondary ? styles.secondaryPressed : styles.pressed),
        style,
      ]}>
      <Text style={[styles.text, secondary && styles.secondaryText, disabled && styles.disabledText]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    borderRadius: Radius.control,
    minHeight: 52,
    width: '100%',
    paddingVertical: 14,
    paddingHorizontal: Spacing.lg,
    backgroundColor: Colors.light.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondary: {
    backgroundColor: Colors.light.surface,
    borderWidth: 2,
    borderColor: Colors.light.primary,
  },
  text: {
    color: '#FFFFFF',
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
  },
  secondaryText: {
    color: Colors.light.primary,
  },
  disabled: {
    backgroundColor: Colors.light.disabled,
    borderColor: Colors.light.disabled,
  },
  disabledText: {
    color: Colors.light.disabledText,
  },
  pressed: {
    backgroundColor: Colors.light.primaryPressed,
  },
  secondaryPressed: {
    backgroundColor: Colors.light.primarySoft,
  },
});
