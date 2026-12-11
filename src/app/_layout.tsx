import { useEffect, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ColorValue,
  type TextProps,
} from 'react-native';
import { Tabs, usePathname, useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PostHogProvider } from 'posthog-react-native';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  Inter_800ExtraBold,
  useFonts,
} from '@expo-google-fonts/inter';

import { AppStripeProvider } from '@/components/AppStripeProvider';
import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { getCurrentSession, subscribeToSessionChanges } from '@/lib/auth';
import { hasAuthPayload, noteAuthCallbackUrl } from '@/lib/authCallbackUrl';
import { isStripePaymentReturnUrl } from '@/lib/stripeReturnUrl';
import { hydrateLanguage, setLanguage, supportedLanguages, t, useLanguage } from '@/lib/i18n';
import type { Session } from '@supabase/supabase-js';
import { analyticsClient } from '@/lib/analytics';
import '@/global.css';

const ApplicationText = Text as typeof Text & { defaultProps?: TextProps };
const inheritedTextStyle = ApplicationText.defaultProps?.style;

export default function RootLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const hideTabs = pathname === '/login' || pathname.startsWith('/auth/') || pathname.startsWith('/admin/') || pathname === '/checkout-success';
  const [session, setSession] = useState<Session | null>(null);
  const languageCode = useLanguage();
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false);
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
  });

  useEffect(() => {
    void hydrateLanguage();
  }, []);

  useEffect(() => {
    let active = true;

    const handle = (url: string | null) => {
      if (!url || isStripePaymentReturnUrl(url) || !hasAuthPayload(url)) {
        return;
      }
      noteAuthCallbackUrl(url);
      if (Platform.OS === 'web' && typeof window !== 'undefined' && hasAuthPayload(window.location.href)) {
        window.history.replaceState(window.history.state, '', '/auth/callback');
      }
      if (pathname !== '/auth/callback') {
        router.push('/auth/callback');
      }
    };

    void Linking.getInitialURL().then((url) => {
      if (active) {
        handle(url);
      }
    });
    const subscription = Linking.addEventListener('url', (event) => handle(event.url));
    const onWebLocation = () => handle(window.location.href);
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('hashchange', onWebLocation);
      window.addEventListener('popstate', onWebLocation);
    }

    return () => {
      active = false;
      subscription.remove();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('hashchange', onWebLocation);
        window.removeEventListener('popstate', onWebLocation);
      }
    };
  }, [pathname, router]);

  useEffect(() => {
    let active = true;

    void getCurrentSession()
      .then((nextSession) => {
        if (active) {
          setSession(nextSession);
        }
      })
      .catch(() => {
        if (active) {
          setSession(null);
        }
      });

    const unsubscribe = subscribeToSessionChanges((nextSession) => {
      setSession(nextSession);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const accountTarget = session ? '/account' : '/login';
  const currentLanguage = supportedLanguages.find((language) => language.code === languageCode) ?? supportedLanguages[0];
  const compactHeader = width < 420;
  const compactLanguageLabel = languageCode === 'ht' && width >= 240 ? 'Kreyòl' : languageCode.toUpperCase();

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.documentElement.lang = languageCode;
      document.title = 'boulio.';
    }
  }, [languageCode]);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  ApplicationText.defaultProps = {
    ...ApplicationText.defaultProps,
    style: [inheritedTextStyle, { fontFamily: fontsLoaded ? Fonts.regular : Fonts.fallback }],
  };

  return (
    <AppStripeProvider>
      <PostHogProvider client={analyticsClient} autocapture={false}>
      <View style={styles.shell}>
        <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t('language')}: ${currentLanguage.label}`}
            onPress={() => setLanguagePickerOpen(true)}
            style={styles.languageButton}>
            <Text numberOfLines={1} style={styles.languageText}>
              {compactHeader ? compactLanguageLabel : currentLanguage.label}
            </Text>
            <Text style={styles.languageChevron}>⌄</Text>
          </Pressable>
          {pathname === '/' ? (
            <View style={styles.brandSpacer} />
          ) : (
            <Text numberOfLines={1} style={[styles.brandName, compactHeader && styles.brandNameCompact]}>
              {t('appName')}
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={session ? t('account') : t('signIn')}
            onPress={() => router.push(accountTarget)}
            style={styles.accountButton}>
            <Text numberOfLines={1} style={styles.accountText}>
              {compactHeader ? t('account') : session ? t('account') : t('signIn')}
            </Text>
          </Pressable>
        </View>

        <Tabs
          screenOptions={{
            headerShown: false,
            tabBarActiveTintColor: Colors.light.gold,
            tabBarInactiveTintColor: Colors.light.muted,
            tabBarShowLabel: true,
            tabBarItemStyle: {
              flex: 1,
              minWidth: 0,
              paddingTop: 4,
              paddingBottom: 4,
              alignItems: 'center',
              justifyContent: 'center',
            },
            tabBarIconStyle: {
              marginTop: 0,
            },
            tabBarStyle: {
              position: 'relative',
              height: 76 + insets.bottom,
              borderRadius: 0,
              backgroundColor: Colors.light.surface,
              borderTopColor: Colors.light.border,
              borderTopWidth: 1,
              elevation: 0,
              paddingHorizontal: 0,
              paddingBottom: insets.bottom + 4,
              display: hideTabs ? 'none' : 'flex',
            },
          }}>
          <Tabs.Screen
            name="index"
            options={{
              title: t('home'),
              tabBarLabel: ({ color }) => <Text style={[styles.tabLabel, { color }]}>{t('home')}</Text>,
              tabBarIcon: ({ color, focused }) => <TabIcon glyph="⌂" color={color} focused={focused} />,
            }}
          />
          <Tabs.Screen
            name="results"
            options={{
              title: t('results'),
              tabBarLabel: ({ color }) => <Text style={[styles.tabLabel, { color }]}>{t('results')}</Text>,
              tabBarIcon: ({ color, focused }) => <TabIcon glyph="▥" color={color} focused={focused} />,
            }}
          />
          <Tabs.Screen
            name="topup"
            options={{
              title: t('topup'),
              tabBarLabel: ({ color }) => <Text style={[styles.tabLabel, { color }]}>{t('topup')}</Text>,
              tabBarIcon: ({ color, focused }) => <TabIcon glyph="＋" color={color} focused={focused} />,
            }}
          />
          <Tabs.Screen name="admin/fulfillment" options={{ href: null }} />
          <Tabs.Screen name="checkout-success" options={{ href: null }} />
          <Tabs.Screen name="notifications" options={{ href: null }} />
          <Tabs.Screen name="account" options={{ href: null }} />
          <Tabs.Screen name="login" options={{ href: null }} />
          <Tabs.Screen name="auth/callback" options={{ href: null }} />
          <Tabs.Screen name="[...requestPath]" options={{ href: null }} />
        </Tabs>

        <Modal
          visible={languagePickerOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setLanguagePickerOpen(false)}>
          <Pressable style={styles.modalBackdrop} onPress={() => setLanguagePickerOpen(false)}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>{t('language')}</Text>
              <ScrollView contentContainerStyle={styles.languageList} showsVerticalScrollIndicator={false}>
                {supportedLanguages.map((language) => {
                  const selected = language.code === languageCode;
                  return (
                    <Pressable
                      key={language.code}
                      accessibilityRole="button"
                      onPress={() => {
                        setLanguage(language.code);
                        setLanguagePickerOpen(false);
                      }}
                      style={[styles.languageRow, selected && styles.languageRowSelected]}>
                      <Text style={[styles.languageRowText, selected && styles.languageRowTextSelected]}>
                        {language.label}
                      </Text>
                      <Text
                        accessibilityElementsHidden
                        importantForAccessibility="no"
                        style={[styles.languageCheck, selected ? styles.languageCheckSelected : styles.languageCheckReserved]}>
                        ✓
                      </Text>
                      <Text style={[styles.languageRowCode, selected && styles.languageRowTextSelected]}>
                        {language.code.toUpperCase()}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              <Pressable accessibilityRole="button" onPress={() => setLanguagePickerOpen(false)} style={styles.closeButton}>
                <Text style={styles.closeText}>Close</Text>
              </Pressable>
            </View>
          </Pressable>
        </Modal>
      </View>
      <StatusBar style="auto" />
    </PostHogProvider>
    </AppStripeProvider>
  );
}

function TabIcon({ glyph, color, focused }: { glyph: string; color: ColorValue; focused: boolean }) {
  return (
    <View style={styles.tabIconWrap}>
      <Text style={[styles.tabIcon, focused && styles.tabIconFocused, { color }]}>{glyph}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  shell: {
    flex: 1,
    backgroundColor: Colors.light.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.md,
    paddingBottom: 12,
    gap: Spacing.xs,
    backgroundColor: Colors.light.surface,
    borderBottomWidth: 1,
    borderBottomColor: Colors.light.border,
  },
  languageButton: {
    flex: 1,
    minWidth: 0,
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  languageText: {
    ...Typography.label,
    fontFamily: Fonts.semiBold,
    flexShrink: 1,
    color: Colors.light.text,
  },
  languageChevron: {
    fontFamily: Fonts.bold,
    marginTop: -3,
    fontSize: 17,
    lineHeight: 20,
    fontWeight: '700',
    color: Colors.light.text,
  },
  accountButton: {
    flex: 1,
    minWidth: 0,
    minHeight: Layout.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountText: {
    ...Typography.label,
    fontFamily: Fonts.semiBold,
    textAlign: 'right',
    alignSelf: 'stretch',
    color: Colors.light.text,
  },
  brandName: {
    fontFamily: Fonts.extraBold,
    flex: 1,
    minWidth: 0,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '800',
    textAlign: 'center',
    color: Colors.light.text,
  },
  brandNameCompact: {
    fontSize: 14,
    lineHeight: 18,
  },
  brandSpacer: {
    flex: 1,
    minWidth: 0,
  },
  tabIcon: {
    fontFamily: Fonts.semiBold,
    fontSize: 20,
    lineHeight: 20,
    fontWeight: '600',
    textAlign: 'center',
  },
  tabLabel: {
    fontFamily: Fonts.semiBold,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '600',
    marginBottom: 8,
  },
  tabIconFocused: {
    fontFamily: Fonts.extraBold,
    fontWeight: '800',
  },
  tabIconWrap: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.28)',
    justifyContent: 'center',
    paddingHorizontal: Spacing.lg,
  },
  modalCard: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    borderRadius: Radius.lg,
    backgroundColor: Colors.light.surface,
    borderWidth: 1,
    borderColor: Colors.light.border,
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  modalTitle: {
    fontFamily: Fonts.semiBold,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '600',
    color: Colors.light.text,
  },
  languageList: {
    gap: 8,
  },
  languageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  languageRowSelected: {
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.primarySoft,
  },
  languageCheck: {
    width: 18,
    fontFamily: Fonts.bold,
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
    textAlign: 'center',
  },
  languageCheckSelected: {
    color: Colors.light.primary,
    opacity: 1,
  },
  languageCheckReserved: {
    opacity: 0,
  },
  languageRowText: {
    fontFamily: Fonts.medium,
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    color: Colors.light.text,
    fontWeight: '500',
  },
  languageRowCode: {
    fontFamily: Fonts.semiBold,
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  languageRowTextSelected: {
    color: Colors.light.primary,
    fontFamily: Fonts.semiBold,
  },
  closeButton: {
    alignSelf: 'flex-start',
    minHeight: 40,
    paddingHorizontal: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    fontFamily: Fonts.medium,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '500',
    color: Colors.light.textSecondary,
  },
});
