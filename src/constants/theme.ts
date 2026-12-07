import { Platform } from 'react-native';

const premiumLight = {
  background: '#F7F8FA',
  surface: '#FFFFFF',
  surfaceMuted: '#F8FAFC',
  surfaceAlt: '#F8FAFC',
  border: '#E5E7EB',
  textPrimary: '#111827',
  textSecondary: '#6B7280',
  textTertiary: '#9CA3AF',
  primary: '#0D1726',
  primaryPressed: '#1B2A40',
  success: '#16A34A',
  danger: '#DC2626',
  warning: '#F59E0B',
} as const;

const premiumDark = {
  background: '#0B1020',
  surface: '#111827',
  surfaceMuted: '#172033',
  surfaceAlt: '#141B2D',
  border: '#24314A',
  textPrimary: '#F5F7FA',
  textSecondary: '#C5CBD6',
  textTertiary: '#8B94A6',
  primary: '#60A5FA',
  primaryPressed: '#3B82F6',
  success: '#4ADE80',
  danger: '#F87171',
  warning: '#FBBF24',
} as const;

export const Colors = {
  light: {
    ...premiumLight,
    background: premiumLight.background,
    surface: premiumLight.surface,
    surfaceAlt: premiumLight.surfaceAlt,
    border: premiumLight.border,
    text: premiumLight.textPrimary,
    muted: premiumLight.textSecondary,
    primary: premiumLight.primary,
    primarySoft: '#EEF1F5',
    gold: '#B7924A',
    accentRed: premiumLight.danger,
    accentBlue: premiumLight.primary,
    success: premiumLight.success,
    warning: premiumLight.warning,
  },
  dark: {
    ...premiumDark,
    background: premiumDark.background,
    surface: premiumDark.surface,
    surfaceAlt: premiumDark.surfaceAlt,
    border: premiumDark.border,
    text: premiumDark.textPrimary,
    muted: premiumDark.textSecondary,
    primary: premiumDark.primary,
    primarySoft: '#1E293B',
    accentRed: premiumDark.danger,
    accentBlue: premiumDark.primary,
    success: premiumDark.success,
    warning: premiumDark.warning,
  },
} as const;

export type ThemeColor = keyof typeof Colors.light;

export const Fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semiBold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  extraBold: 'Inter_800ExtraBold',
  fallback: Platform.select({
    ios: 'System',
    android: 'sans-serif',
    web: 'system-ui',
    default: 'System',
  }),
  mono: Platform.select({
    ios: 'ui-monospace',
    web: 'ui-monospace',
    default: 'monospace',
  }),
} as const;

export const Spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
  xxxl: 40,
} as const;

export const Radius = {
  sm: 10,
  md: 16,
  lg: 22,
  xl: 30,
  round: 999,
} as const;

export const Typography = {
  display: {
    fontSize: 38,
    lineHeight: 44,
    fontWeight: '800',
    letterSpacing: -1,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
  },
  body: {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: '400',
  },
  label: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
} as const;

export const Layout = {
  contentMaxWidth: 960,
  readingMaxWidth: 560,
  desktopBreakpoint: 720,
  minTouchTarget: 48,
} as const;

export const SHADOW = Platform.select({
  web: {
    boxShadow: '0 8px 18px rgba(15, 23, 42, 0.06)',
  },
  default: {
    shadowColor: '#0F172A',
    shadowOpacity: 0.06,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 1,
  },
});
