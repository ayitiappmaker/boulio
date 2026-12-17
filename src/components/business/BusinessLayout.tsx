import type { ReactNode } from 'react';
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { BrandLogo } from '@/components/BrandLogo';
import { useLanguage } from '@/lib/i18n';
import {
  BusinessColors,
  BusinessFonts,
} from './businessTheme';

const legalCopy = {
  ht: ['Politik konfidansyalite', 'Politik bonbon', 'Kondisyon itilizasyon'],
  en: ['Privacy Policy', 'Cookie Policy', 'Terms of Use'],
  fr: ['Politique de confidentialité', 'Politique de cookies', "Conditions d’utilisation"],
  es: ['Política de privacidad', 'Política de cookies', 'Términos de uso'],
  pt: ['Política de privacidade', 'Política de cookies', 'Termos de uso'],
};

const legalPaths = [
  '/privacy',
  '/cookies',
  '/terms',
];

type Props = {
  children: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
};

export function BusinessLayout({
  children,
  contentContainerStyle,
}: Props) {
  const { width } = useWindowDimensions();
  const language = useLanguage();
  const compact = width <= 800;

  const labels =
    legalCopy[language as keyof typeof legalCopy]
    ?? legalCopy.ht;

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[styles.main, contentContainerStyle]}>
        {children}
      </View>

      <View style={[
        styles.footer,
        compact && styles.footerCompact,
      ]}>
        <Text style={styles.footerText}>
          © Boulio {new Date().getFullYear()}
        </Text>

        <View style={styles.legalLinks}>
          {labels.map((label, index) => (
            <Pressable
              key={legalPaths[index]}
              accessibilityRole="link"
              onPress={() => {
                void Linking.openURL(
                  'https://boulio.app' + legalPaths[index]
                );
              }}
            >
              <Text style={styles.footerText}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>

        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Boulio home"
          onPress={() => {
            void Linking.openURL('https://boulio.app');
          }}
        >
        <BrandLogo />
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    backgroundColor: BusinessColors.white,
  },
  scrollContent: {
    flexGrow: 1,
    backgroundColor: BusinessColors.white,
  },
  main: {
    flex: 1,
    width: '100%',
    backgroundColor: BusinessColors.white,
  },
  footer: {
    width: '90%',
    maxWidth: 1200,
    alignSelf: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 24,
    paddingVertical: 30,
  },
  footerCompact: {
    flexDirection: 'column',
    gap: 22,
  },
  legalLinks: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 26,
    flexShrink: 1,
  },
  footerText: {
    fontFamily: BusinessFonts.regular,
    fontSize: 14,
    color: BusinessColors.muted,
    textAlign: 'center',
  },
  logo: {
    width: 85,
    height: 40,
  },
});
