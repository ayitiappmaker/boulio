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
import { BrandLogo } from '@/components/BrandLogo';
import { SymbolView } from 'expo-symbols';
import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { hasAuthPayload, noteAuthCallbackUrl } from '@/lib/authCallbackUrl';
import { isStripePaymentReturnUrl } from '@/lib/stripeReturnUrl';
import { hydrateLanguage, setLanguage, supportedLanguages, t, useLanguage } from '@/lib/i18n';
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
          <View style={styles.brandSlot}>
            <BrandLogo />
          </View>
          <View style={styles.headerBalance} />
        </View>

        <Tabs
          screenOptions={{
            headerShown: false,
            tabBarActiveTintColor: Colors.light.primary,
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
              tabBarLabel: ({ color, focused }) => (
                <Text style={[styles.tabLabel, focused && styles.tabLabelActive, { color }]}>{t('home')}</Text>
              ),
              tabBarIcon: ({ color, focused }) => (
                <TabIcon color={color} focused={focused} name={{ ios: 'house.fill', android: 'home', web: 'home' }} />
              ),
            }}
          />
          <Tabs.Screen
            name="topup"
            options={{
              title: t('topup'),
              tabBarLabel: ({ color, focused }) => (
                <Text style={[styles.tabLabel, focused && styles.tabLabelActive, { color }]}>{t('topup')}</Text>
              ),
              tabBarIcon: ({ color, focused }) => (
                <TabIcon color={color} focused={focused} name={{ ios: 'iphone', android: 'smartphone', web: 'smartphone' }} />
              ),
            }}
          />
          <Tabs.Screen
            name="results"
            options={{
              title: t('results'),
              tabBarLabel: ({ color, focused }) => (
                <Text style={[styles.tabLabel, focused && styles.tabLabelActive, { color }]}>{t('results')}</Text>
              ),
              tabBarIcon: ({ color, focused }) => (
                <TabIcon color={color} focused={focused} name={{ ios: 'list.number', android: 'format_list_numbered', web: 'format_list_numbered' }} />
              ),
            }}
          />
          <Tabs.Screen
            name="account"
            options={{
              title: t('account'),
              tabBarLabel: ({ color, focused }) => (
                <Text style={[styles.tabLabel, focused && styles.tabLabelActive, { color }]}>{t('account')}</Text>
              ),
              tabBarIcon: ({ color, focused }) => (
                <TabIcon color={color} focused={focused} name={{ ios: 'person.circle', android: 'account_circle', web: 'account_circle' }} />
              ),
            }}
          />
          <Tabs.Screen name="admin/fulfillment" options={{ href: null }} />
          <Tabs.Screen name="checkout-success" options={{ href: null }} />
          <Tabs.Screen name="notifications" options={{ href: null }} />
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

function TabIcon({
  name,
  color,
  focused,
}: {
  name: { ios: 'house.fill' | 'iphone' | 'list.number' | 'person.circle'; android: 'home' | 'smartphone' | 'format_list_numbered' | 'account_circle'; web: 'home' | 'smartphone' | 'format_list_numbered' | 'account_circle' };
  color: ColorValue;
  focused: boolean;
}) {
  return (
    <View style={[styles.tabIconWrap, focused && styles.tabIconActive]}>
      <SymbolView name={name} size={20} tintColor={color} />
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
  brandSlot: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerBalance: {
    flex: 1,
    minWidth: 0,
  },
  tabLabel: {
    fontFamily: Fonts.medium,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    marginBottom: 8,
    textAlign: 'center',
  },
  tabLabelActive: {
    fontFamily: Fonts.semiBold,
    fontWeight: '600',
  },
  tabIconWrap: {
    width: 32,
    height: 28,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabIconActive: {
    backgroundColor: Colors.light.primarySoft,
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
