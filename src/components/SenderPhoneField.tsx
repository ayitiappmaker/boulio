import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { Colors, Fonts, Layout, Radius, Spacing } from '@/constants/theme';
import type { LanguageCode } from '@/lib/i18n';
import { SENDER_COUNTRIES, senderCountryLabel, type SenderCountryCode } from '@/lib/senderPhone';

type SenderPhoneFieldProps = {
  language: LanguageCode;
  label: string;
  countryCode: SenderCountryCode;
  nationalNumber: string;
  onCountryChange: (countryCode: SenderCountryCode) => void;
  onNationalNumberChange: (value: string) => void;
  error?: string | null;
};

export function SenderPhoneField({
  language,
  label,
  countryCode,
  nationalNumber,
  onCountryChange,
  onNationalNumberChange,
  error,
}: SenderPhoneFieldProps) {
  const [open, setOpen] = useState(false);
  const country = SENDER_COUNTRIES.find((item) => item.code === countryCode) ?? SENDER_COUNTRIES[1];

  return (
    <View style={styles.group}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${senderCountryLabel(country.code, language)} +${country.dialCode}`}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((current) => !current)}
          style={styles.countryButton}>
          <Text style={styles.countryText}>{`+${country.dialCode}`}</Text>
        </Pressable>
        <TextInput
          accessibilityLabel={label}
          value={nationalNumber}
          onChangeText={onNationalNumberChange}
          placeholder="555 123 4567"
          placeholderTextColor={Colors.light.muted}
          keyboardType="phone-pad"
          textContentType="telephoneNumber"
          autoComplete="tel"
          style={styles.input}
        />
      </View>
      {open ? (
        <View style={styles.countryList}>
          {SENDER_COUNTRIES.map((item) => {
            const selected = item.code === country.code;
            return (
              <Pressable
                key={item.code}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                onPress={() => {
                  onCountryChange(item.code);
                  setOpen(false);
                }}
                style={[styles.countryOption, selected && styles.countryOptionSelected]}>
                <Text style={[styles.countryOptionText, selected && styles.countryOptionTextSelected]}>
                  {`${senderCountryLabel(item.code, language)} +${item.dialCode}`}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: {
    gap: Spacing.xs,
  },
  label: {
    color: Colors.light.text,
    fontFamily: Fonts.semiBold,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
  row: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  countryButton: {
    minHeight: 48,
    minWidth: 84,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.sm,
  },
  countryText: {
    color: Colors.light.text,
    fontFamily: Fonts.bold,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
  },
  input: {
    flex: 1,
    minHeight: Layout.minTouchTarget,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.background,
    paddingHorizontal: Spacing.md,
    paddingVertical: 12,
    fontFamily: Fonts.regular,
    fontSize: 16,
    color: Colors.light.text,
  },
  countryList: {
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    overflow: 'hidden',
  },
  countryOption: {
    minHeight: Layout.minTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: Spacing.md,
    backgroundColor: Colors.light.background,
  },
  countryOptionSelected: {
    backgroundColor: Colors.light.primarySoft,
  },
  countryOptionText: {
    color: Colors.light.text,
    fontFamily: Fonts.regular,
    fontSize: 15,
    lineHeight: 20,
  },
  countryOptionTextSelected: {
    fontFamily: Fonts.bold,
    fontWeight: '700',
  },
  error: {
    color: Colors.light.accentRed,
    fontSize: 14,
  },
});
