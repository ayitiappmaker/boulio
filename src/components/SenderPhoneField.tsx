import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { SymbolView } from 'expo-symbols';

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
  onFocus?: TextInputProps['onFocus'];
  error?: string | null;
};

export function SenderPhoneField({
  language,
  label,
  countryCode,
  nationalNumber,
  onCountryChange,
  onNationalNumberChange,
  onFocus,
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
          <SymbolView
            name={{ ios: 'chevron.down', android: 'expand_more', web: 'expand_more' }}
            size={18}
            tintColor={Colors.light.textSecondary}
            style={styles.chevron}
          />
        </Pressable>
        <TextInput
          accessibilityLabel={label}
          value={nationalNumber}
          onChangeText={onNationalNumberChange}
          onFocus={onFocus}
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
    gap: 4,
    minWidth: 0,
    width: '100%',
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
    alignItems: 'center',
    gap: Spacing.xs,
    minWidth: 0,
    width: '100%',
  },
  countryButton: {
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    flexGrow: 0,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surfaceAlt,
    paddingHorizontal: 10,
  },
  chevron: {
    width: 18,
    height: 18,
  },
  countryText: {
    color: Colors.light.text,
    fontFamily: Fonts.bold,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
  },
  input: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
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
