import { useEffect, useRef, useState } from 'react';
import {
  Modal,
  AppState,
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
import { Tabs, usePathname, useRouter, useRootNavigationState, type ErrorBoundaryProps } from 'expo-router';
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

import {
  Outfit_400Regular,
  Outfit_500Medium,
  Outfit_600SemiBold,
  Outfit_700Bold,
} from '@expo-google-fonts/outfit';

import Storefront from './store/[slug]';
import { storeSlugFromHostname } from '@/lib/commercialStore';
import { AppStripeProvider } from '@/components/AppStripeProvider';
import { BrandLogo } from '@/components/BrandLogo';
import { SymbolView } from 'expo-symbols';
import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { hasAuthPayload, noteAuthCallbackUrl } from '@/lib/authCallbackUrl';
import { isStripePaymentReturnUrl } from '@/lib/stripeReturnUrl';
import { hydrateLanguage, setLanguage, supportedLanguages, t, useLanguage } from '@/lib/i18n';
import { analyticsClient, prepareAnalyticsIdentity, reportApplicationError, trackAnalyticsEvent, trackAppLaunch, trackAppStateChange } from '@/lib/analytics';
import { getCurrentSession } from '@/lib/auth';
import { isAuthenticationScreenPath } from '@/lib/authHeaderVisibility';
import {
  useCommercialCallbackPresentation,
} from '@/lib/commercialCallbackPresentation';

import { useCommunityAccess } from '@/lib/communityAccess';
import { getWebRouteRedirect } from '@/lib/webRoutePolicy';
import '@/global.css';

const ApplicationText = Text as typeof Text & { defaultProps?: TextProps };
const inheritedTextStyle = ApplicationText.defaultProps?.style;

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  useEffect(() => { reportApplicationError('render'); }, [error]);
  return <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
    <Text>Something went wrong.</Text>
    <Pressable accessibilityRole="button" onPress={() => { void retry(); }}><Text>Try again</Text></Pressable>
  </View>;
}

export default function RootLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const navigationState = useRootNavigationState();
  const webRedirect = Platform.OS === 'web' && !(typeof window !== 'undefined' && storeSlugFromHostname(window.location.hostname))
    ? getWebRouteRedirect(pathname)
    : null;
  const communityAccess = useCommunityAccess();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const commercialCallback =
    useCommercialCallbackPresentation();

  const isBusinessRoute =
    pathname === '/business' ||
    pathname.startsWith('/business/') ||
    (
      pathname === '/auth/callback' &&
      commercialCallback
    );
  const isAuthenticationScreen = isAuthenticationScreenPath(pathname);
  const hideTabs = Platform.OS === 'web' || pathname === '/business' || pathname.startsWith('/business/') || pathname === '/login' || pathname.startsWith('/auth/') || pathname.startsWith('/admin/') || pathname === '/checkout-success';
  const mobileConsumerHeader =
    !isAuthenticationScreen &&
    !isBusinessRoute &&
    !hideTabs &&
    Platform.OS !== 'web';

  const hideProfileHeader =
    mobileConsumerHeader &&
    /^\/community\/[^/]+\/?$/.test(pathname);

  const languageCode = useLanguage();
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false);
  const [analyticsIdentityReady, setAnalyticsIdentityReady] = useState(false);
  const communityViewRecorded = useRef(false);
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
    Outfit_400Regular,
    Outfit_500Medium,
    Outfit_600SemiBold,
    Outfit_700Bold,
  });

  useEffect(() => {
    void hydrateLanguage();
  }, []);

  useEffect(() => {
    void getCurrentSession().then(prepareAnalyticsIdentity).then(() => {
      setAnalyticsIdentityReady(true);
      void trackAppLaunch();
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!analyticsIdentityReady) return;
    const listener = AppState.addEventListener('change', trackAppStateChange);
    return () => listener.remove();
  }, [analyticsIdentityReady]);

  useEffect(() => {
    if (!analyticsIdentityReady) return;
    if (pathname === '/topup') trackAnalyticsEvent('airtime_service_opened');
    if (pathname === '/results') trackAnalyticsEvent('lottery_results_opened');
  }, [pathname, analyticsIdentityReady]);

  useEffect(() => {
    if (!analyticsIdentityReady) return;
    if (pathname !== '/community') communityViewRecorded.current = false;
    else if (communityAccess === 'allowed' && !communityViewRecorded.current) {
      communityViewRecorded.current = true;
      trackAnalyticsEvent('community_viewed');
    }
  }, [pathname, analyticsIdentityReady, communityAccess]);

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
    if (!navigationState?.key || !webRedirect) return;

    if (
      typeof window !== 'undefined' &&
      hasAuthPayload(window.location.href) &&
      !isStripePaymentReturnUrl(window.location.href)
    ) {
      return;
    }

    router.replace(webRedirect as '/business' | '/business/login');
  }, [navigationState?.key, webRedirect, router]);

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

  if (Platform.OS === 'web' && typeof window !== 'undefined' && storeSlugFromHostname(window.location.hostname)) return <Storefront />;

  return (
    <AppStripeProvider>
      <PostHogProvider client={analyticsClient} autocapture={false}>
      <View style={styles.shell}>
        {hideProfileHeader ? (
          <View style={{ height: insets.top }} />
        ) : (
        <View style={[
            styles.header,
            { paddingTop: insets.top + 8 },
            isBusinessRoute && Platform.OS !== 'web' && {
              flexDirection: 'row-reverse',
              minHeight: 78,
              width: '90%',
              maxWidth: 1200,
              alignSelf: 'center',
              borderBottomWidth: 0,
            },
          ]}>
          {Platform.OS === 'web' && !mobileConsumerHeader ? (
            <View style={styles.webHomeSlot}><Pressable
              accessibilityRole="link"
              accessibilityLabel={t('returnToWebsite')}
              onPress={() => { void Linking.openURL('https://boulio.app'); }}
              style={styles.homeButton}
            >
              <SymbolView
                name={{ ios: 'house', android: 'home', web: 'home' }}
                size={22}
                tintColor={Colors.light.primary}
              />
            </Pressable></View>
          ) : null}
          {Platform.OS !== 'web' && !mobileConsumerHeader && <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t('language')}: ${currentLanguage.label}`}
            onPress={() => setLanguagePickerOpen(true)}
            style={[
                styles.languageButton,
                isBusinessRoute && {
                  flex: 0,
                  flexShrink: 0,
                  minWidth: 120,
                  justifyContent: 'flex-end',
                },
              ]}>
            <Text numberOfLines={1} style={styles.languageText}>
              {compactHeader ? compactLanguageLabel : currentLanguage.label}
            </Text>
            <Text style={styles.languageChevron}>⌄</Text>
          </Pressable>}
          <View style={[
              styles.brandSlot,
              mobileConsumerHeader && {
                alignItems: 'flex-start',
              },
              isBusinessRoute && Platform.OS !== 'web' && {
                alignItems: 'flex-start',
              },
            ]}>
            {Platform.OS === 'web' ? (
                <Pressable accessibilityRole="link" accessibilityLabel={t('returnToWebsite')} onPress={() => { void Linking.openURL('https://boulio.app'); }}>
                  <BrandLogo />
                </Pressable>
              ) : isBusinessRoute ? (
                <Pressable
                  accessibilityRole="link"
                  accessibilityLabel="Boulio home"
                  onPress={() => {
                    void Linking.openURL('https://boulio.app');
                  }}
                >
                  <BrandLogo />
                </Pressable>
              ) : <BrandLogo />}
          </View>
          {Platform.OS === 'web' || mobileConsumerHeader ? (
            <View style={[
              styles.webHeaderActions,
              mobileConsumerHeader && { flex: 1.5 },
            ]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t('language')}: ${currentLanguage.label}`}
              onPress={() => setLanguagePickerOpen(true)}
              style={styles.webLanguageButton}
            >
              <Text numberOfLines={1} style={styles.languageText}>
                {compactHeader ? compactLanguageLabel : currentLanguage.label}
              </Text>
              <Text style={styles.languageChevron}>⌄</Text>
            </Pressable>
            {Platform.OS !== 'web' && !isBusinessRoute && !isAuthenticationScreen && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('account')}
                onPress={() => router.navigate('/account')}
                style={styles.headerAccountButton}
              >
                <TabIcon
                  color={Colors.light.primary}
                  name={{ ios: 'person.circle', android: 'account_circle', web: 'account_circle' }}
                />
              </Pressable>
            )}
            </View>
          ) : !isBusinessRoute ? (
            <View style={styles.headerBalance}>
              {!isAuthenticationScreen && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('account')}
                  onPress={() => router.navigate('/account')}
                  style={styles.headerAccountButton}
                >
                  <TabIcon
                    color={Colors.light.primary}
                    name={{ ios: 'person.circle', android: 'account_circle', web: 'account_circle' }}
                  />
                </Pressable>
              )}
            </View>
          ) : null}
        </View>
        )}

        <Tabs
          screenOptions={{
            headerShown: false,
            tabBarActiveTintColor: Colors.light.primary,
            tabBarInactiveTintColor: Colors.light.textSecondary,
            tabBarShowLabel: true,
            tabBarItemStyle: {
              flex: 1,
              minWidth: 0,
              paddingTop: 8,
              paddingBottom: 8,
              alignItems: 'center',
              justifyContent: 'center',
            },
            tabBarIconStyle: {
              width: 26,
              height: 26,
              marginTop: 0,
              marginBottom: 2,
            },
            tabBarStyle: {
              position: 'relative',
              height: 64 + insets.bottom,
              borderRadius: 0,
              backgroundColor: Colors.light.background,
              borderTopColor: Colors.light.border,
              borderTopWidth: 1,
              elevation: 0,
              shadowOpacity: 0,
              shadowRadius: 0,
              shadowOffset: { width: 0, height: 0 },
              paddingHorizontal: 0,
              paddingBottom: insets.bottom,
              display: hideTabs ? 'none' : 'flex',
              ...(Platform.OS === 'web' ? { boxShadow: 'none' } : null),
            },
          }}>
          <Tabs.Screen
            name="index"
            options={{
              title: t('home'),
              tabBarLabel: ({ color, focused }) => (
                <Text style={[styles.tabLabel, focused && styles.tabLabelActive, { color }]}>{t('home')}</Text>
              ),
              tabBarIcon: ({ color }) => (
                <TabIcon color={color} name={{ ios: 'house', android: 'home', web: 'home' }} />
              ),
            }}
          />
          <Tabs.Screen
            name="topup"
            options={{
              title: t('topup'),
              tabBarHideOnKeyboard: true,
              tabBarLabel: ({ color, focused }) => (
                <Text style={[styles.tabLabel, focused && styles.tabLabelActive, { color }]}>{t('topup')}</Text>
              ),
              tabBarIcon: ({ color }) => (
                <TabIcon color={color} name={{ ios: 'iphone', android: 'smartphone', web: 'smartphone' }} />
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
              tabBarIcon: ({ color }) => (
                <TabIcon color={color} name={{ ios: 'list.number', android: 'format_list_numbered', web: 'format_list_numbered' }} />
              ),
            }}
          />
          <Tabs.Screen
            name="community"
            options={{
              href: communityAccess === 'allowed' ? undefined : null,
              title: t('community'),
              tabBarLabel: ({ color, focused }) => (
                <Text style={[styles.tabLabel, styles.communityTabLabel, focused && styles.tabLabelActive, { color }]}>
                  {t('community')}
                </Text>
              ),
              tabBarIcon: ({ color }) => (
                <TabIcon color={color} name={{ ios: 'person.3', android: 'groups', web: 'groups' }} />
              ),
            }}
          />
          <Tabs.Screen
            name="account"
            options={{
              href: null,
              title: t('account'),
              tabBarLabel: ({ color, focused }) => (
                <Text style={[styles.tabLabel, focused && styles.tabLabelActive, { color }]}>{t('account')}</Text>
              ),
              tabBarIcon: ({ color }) => (
                <TabIcon color={color} name={{ ios: 'person.circle', android: 'account_circle', web: 'account_circle' }} />
              ),
            }}
          />
          <Tabs.Screen name="store/[slug]" options={{ href: null }} />
          <Tabs.Screen name="admin/fulfillment" options={{ href: null }} />
          <Tabs.Screen name="checkout-success" options={{ href: null }} />
          <Tabs.Screen name="notifications" options={{ href: null }} />
          <Tabs.Screen name="login" options={{ href: null }} />
          <Tabs.Screen name="register-choice" options={{ href: null }} />
            <Tabs.Screen name="business/index" options={{ href: null }} />
            <Tabs.Screen name="business/login" options={{ href: null }} />
            <Tabs.Screen name="business/register" options={{ href: null }} />
            <Tabs.Screen name="business/invite" options={{ href: null }} />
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
}: {
  name: { ios: 'house' | 'iphone' | 'list.number' | 'person.3' | 'person.circle'; android: 'home' | 'smartphone' | 'format_list_numbered' | 'groups' | 'account_circle'; web: 'home' | 'smartphone' | 'format_list_numbered' | 'groups' | 'account_circle' };
  color: ColorValue;
}) {
  return <SymbolView name={name} size={25} tintColor={color} style={styles.tabIcon} />;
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
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  headerAccountButton: {
    minWidth: Layout.minTouchTarget,
    minHeight: Layout.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  homeButton: {
    width: 44,
    height: 44,
    borderWidth: 1,
    borderColor: Colors.light.primary,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webHomeSlot: {
    flex: 1,
    minWidth: 0,
    alignItems: 'flex-start',
  },
  webHeaderActions: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  webLanguageButton: {
    flex: 1,
    minWidth: 0,
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  tabIcon: {
    width: 25,
    height: 25,
  },
  tabLabel: {
    fontFamily: Fonts.medium,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    textAlign: 'center',
  },
  tabLabelActive: {
    fontFamily: Fonts.medium,
    fontWeight: '500',
  },
  communityTabLabel: {
    fontSize: 10,
    letterSpacing: -0.2,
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
