import type { LanguageCode } from '@/lib/i18n';

const E164_PATTERN = /^\+[1-9]\d{7,14}$/;

export const SENDER_COUNTRIES = [
  { code: 'HT', dialCode: '509', nationalLengths: [8], labels: { ht: 'Ayiti', en: 'Haiti', fr: 'Haïti', es: 'Haití', pt: 'Haiti' } },
  { code: 'US', dialCode: '1', nationalLengths: [10], labels: { ht: 'Etazini', en: 'United States', fr: 'États-Unis', es: 'Estados Unidos', pt: 'Estados Unidos' } },
  { code: 'CA', dialCode: '1', nationalLengths: [10], labels: { ht: 'Kanada', en: 'Canada', fr: 'Canada', es: 'Canadá', pt: 'Canadá' } },
  { code: 'DO', dialCode: '1', nationalLengths: [10], labels: { ht: 'Repiblik Dominikèn', en: 'Dominican Republic', fr: 'République dominicaine', es: 'República Dominicana', pt: 'República Dominicana' } },
  { code: 'FR', dialCode: '33', nationalLengths: [9], labels: { ht: 'Frans', en: 'France', fr: 'France', es: 'Francia', pt: 'França' } },
  { code: 'MX', dialCode: '52', nationalLengths: [10], labels: { ht: 'Meksik', en: 'Mexico', fr: 'Mexique', es: 'México', pt: 'México' } },
  { code: 'BR', dialCode: '55', nationalLengths: [10, 11], labels: { ht: 'Brezil', en: 'Brazil', fr: 'Brésil', es: 'Brasil', pt: 'Brasil' } },
  { code: 'CL', dialCode: '56', nationalLengths: [9], labels: { ht: 'Chili', en: 'Chile', fr: 'Chili', es: 'Chile', pt: 'Chile' } },
  { code: 'CO', dialCode: '57', nationalLengths: [10], labels: { ht: 'Kolonbi', en: 'Colombia', fr: 'Colombie', es: 'Colombia', pt: 'Colômbia' } },
  { code: 'ES', dialCode: '34', nationalLengths: [9], labels: { ht: 'Espay', en: 'Spain', fr: 'Espagne', es: 'España', pt: 'Espanha' } },
] as const;

export type SenderCountryCode = (typeof SENDER_COUNTRIES)[number]['code'];

export const DEFAULT_SENDER_COUNTRY: SenderCountryCode = 'US';

export function senderCountryLabel(code: SenderCountryCode, language: LanguageCode) {
  const country = SENDER_COUNTRIES.find((item) => item.code === code);
  return country ? country.labels[language] : code;
}

export function normalizeSenderPhone(countryCode: SenderCountryCode, nationalNumber: string) {
  const trimmed = nationalNumber.trim();
  if (trimmed.startsWith('+')) {
    return normalizeE164(trimmed);
  }

  const country = SENDER_COUNTRIES.find((item) => item.code === countryCode);
  if (!country) {
    return null;
  }

  const digits = nationalNumber.replace(/\D/g, '');
  if (!acceptsNationalLength(country.nationalLengths, digits.length) || digits.startsWith('0')) {
    return null;
  }

  return normalizeE164(`+${country.dialCode}${digits}`);
}

export function normalizeE164(value: string) {
  const compact = value.trim().replace(/[^\d+]/g, '');
  const withPlus = compact.startsWith('+') ? compact : compact;
  if (!E164_PATTERN.test(withPlus)) {
    return null;
  }
  const dialMatch = [...SENDER_COUNTRIES].sort((left, right) => right.dialCode.length - left.dialCode.length).find((country) => {
    const national = withPlus.slice(country.dialCode.length + 1);
    return withPlus.startsWith(`+${country.dialCode}`) && acceptsNationalLength(country.nationalLengths, national.length);
  });
  return dialMatch ? withPlus : null;
}

function acceptsNationalLength(lengths: readonly number[], length: number) {
  return lengths.some((item) => item === length);
}

export function splitSenderPhone(e164: string | null | undefined, preferredCountry: SenderCountryCode = DEFAULT_SENDER_COUNTRY) {
  const normalized = e164 ? normalizeE164(e164) : null;
  if (!normalized) {
    return null;
  }

  const matches = SENDER_COUNTRIES.filter((country) => {
    const national = normalized.slice(country.dialCode.length + 1);
    return normalized.startsWith(`+${country.dialCode}`) && acceptsNationalLength(country.nationalLengths, national.length);
  }).sort((left, right) => right.dialCode.length - left.dialCode.length);

  const preferred = matches.find((country) => country.code === preferredCountry);
  const country = preferred ?? matches[0];
  if (!country) {
    return null;
  }

  return {
    countryCode: country.code,
    nationalNumber: normalized.slice(country.dialCode.length + 1),
  };
}
