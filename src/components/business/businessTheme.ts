import { StyleSheet } from 'react-native';

export const BusinessColors = {
  primary: '#116149',
  primaryHover: '#0c4936',
  ink: '#142c24',
  muted: '#66736c',
  surface: '#f3f8f5',
  secondary: '#f1f4f2',
  secondaryHover: '#e8eeea',
  border: '#dce5df',
  white: '#ffffff',
  danger: '#b42318',
} as const;

export const BusinessFonts = {
  regular: 'Outfit_400Regular',
  medium: 'Outfit_500Medium',
  semiBold: 'Outfit_600SemiBold',
  bold: 'Outfit_700Bold',
} as const;

export const BusinessStyles = StyleSheet.create({
  page: {
    flex: 1,
    backgroundColor: BusinessColors.white,
  },
  container: {
    width: '90%',
    maxWidth: 1200,
    alignSelf: 'center',
  },
  form: {
    width: '100%',
    maxWidth: 390,
    alignSelf: 'center',
    gap: 14,
  },
  title: {
    fontSize: 44,
    lineHeight: 49,
    fontFamily: BusinessFonts.medium,
    letterSpacing: -1.5,
    textAlign: 'center',
    color: BusinessColors.ink,
  },
  subtitle: {
    fontFamily: BusinessFonts.regular,
    fontSize: 17,
    lineHeight: 28,
    textAlign: 'center',
    color: BusinessColors.muted,
  },
  input: {
    fontFamily: BusinessFonts.regular,
    minHeight: 52,
    borderWidth: 1,
    borderColor: BusinessColors.border,
    borderRadius: 14,
    paddingHorizontal: 16,
    fontSize: 16,
    color: BusinessColors.ink,
    backgroundColor: BusinessColors.white,
  },
  primaryButton: {
    minHeight: 54,
    borderRadius: 100,
    backgroundColor: BusinessColors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 16,
  },
  primaryButtonText: {
    color: BusinessColors.white,
    fontSize: 16,
    fontFamily: BusinessFonts.medium,
  },
  secondaryButton: {
    minHeight: 54,
    borderRadius: 100,
    backgroundColor: BusinessColors.secondary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 16,
  },
  secondaryButtonText: {
    color: BusinessColors.ink,
    fontSize: 16,
    fontFamily: BusinessFonts.medium,
  },
  footerText: {
    fontFamily: BusinessFonts.regular,
    fontSize: 14,
    color: BusinessColors.muted,
  },
});
