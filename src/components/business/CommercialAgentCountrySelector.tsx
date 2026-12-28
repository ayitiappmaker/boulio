import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useLanguage } from '@/lib/i18n';
import {
  COMMERCIAL_AGENT_COUNTRIES,
  getCommercialAgentCurrency,
} from '@/lib/commercialAgentCountry';
import type { CommercialAgentCountry } from '@/lib/commercialAgentCountry';
import { BusinessColors as C, BusinessFonts as F } from './businessTheme';

const labels = {
  en: { country: 'Country', currency: 'Operating currency', US: 'United States', HT: 'Haiti', DO: 'Dominican Republic', BR: 'Brazil', CL: 'Chile', CA: 'Canada' },
  ht: { country: 'Peyi', currency: 'Lajan operasyon', US: 'Etazini', HT: 'Ayiti', DO: 'Repiblik Dominikèn', BR: 'Brezil', CL: 'Chili', CA: 'Kanada' },
  fr: { country: 'Pays', currency: 'Devise opérationnelle', US: 'États-Unis', HT: 'Haïti', DO: 'République dominicaine', BR: 'Brésil', CL: 'Chili', CA: 'Canada' },
  es: { country: 'País', currency: 'Moneda operativa', US: 'Estados Unidos', HT: 'Haití', DO: 'República Dominicana', BR: 'Brasil', CL: 'Chile', CA: 'Canadá' },
  pt: { country: 'País', currency: 'Moeda operacional', US: 'Estados Unidos', HT: 'Haiti', DO: 'República Dominicana', BR: 'Brasil', CL: 'Chile', CA: 'Canadá' },
};

const countries = Object.keys(
  COMMERCIAL_AGENT_COUNTRIES,
) as CommercialAgentCountry[];

type Props = {
  value: CommercialAgentCountry;
  onChange: (country: CommercialAgentCountry) => void;
  disabled?: boolean;
};

export function CommercialAgentCountrySelector({
  value,
  onChange,
  disabled = false,
}: Props) {
  const language = useLanguage();
  const locale = language in labels
    ? language as keyof typeof labels
    : 'ht';
  const d = labels[locale];
  const [open, setOpen] = useState(false);

  return (
    <View style={s.container}>
      <Text style={s.label}>{d.country}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={d.country}
        accessibilityState={{ expanded: open && !disabled, disabled }}
        disabled={disabled}
        onPress={() => setOpen(current => !current)}
        style={[s.control, disabled && s.disabled]}
      >
        <Text style={s.text}>{d[value]}</Text>
        <Text style={s.label}>{open && !disabled ? '▲' : '▼'}</Text>
      </Pressable>
      {open && !disabled && (
        <View style={s.options}>
          {countries.map(country => (
            <Pressable
              key={country}
              accessibilityRole="button"
              accessibilityState={{ selected: country === value }}
              onPress={() => {
                onChange(country);
                setOpen(false);
              }}
              style={[
                s.option,
                country === value && s.selected,
              ]}
            >
              <Text style={s.text}>{d[country]}</Text>
              <Text style={s.label}>
                {getCommercialAgentCurrency(country)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      <Text style={s.label}>
        {d.currency}: {getCommercialAgentCurrency(value)}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  container: { gap: 6 },
  label: {
    color: C.muted,
    fontFamily: F.regular,
    fontSize: 14,
  },
  text: {
    color: C.ink,
    fontFamily: F.medium,
    fontSize: 15,
  },
  control: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  options: {
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 10,
    overflow: 'hidden',
  },
  option: {
    minHeight: 44,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  selected: {
    backgroundColor: '#F3F4F6',
  },
  disabled: { opacity: 0.5 },
});
