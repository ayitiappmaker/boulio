import { useEffect, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';

import { PrimaryButton } from '@/components/PrimaryButton';
import { Colors, Layout, Radius, Spacing } from '@/constants/theme';
import { completeAuthCallback, updatePassword, type AuthCallbackResult } from '@/lib/auth';
import { hasAuthPayload, takeAuthCallbackUrl, type AuthLinkFailure } from '@/lib/authCallbackUrl';
import { t, useLanguage } from '@/lib/i18n';
import { isPasswordLongEnough } from '@/lib/passwordPolicy';
import { getCurrentSession } from '@/lib/auth';
import { getRegistrationDraft } from '@/lib/commercialRegistrationDraft';
import { getAgentInvitationToken } from '@/lib/commercialAgentInvitationIntent';
import {
  setCommercialCallbackPresentation,
} from '@/lib/commercialCallbackPresentation';

import {
  BusinessLayout,
} from '@/components/business/BusinessLayout';

import {
  BusinessColors,
  BusinessFonts,
  BusinessStyles,
} from '@/components/business/businessTheme';

import { SymbolView } from 'expo-symbols';
import { useCommercialCopy } from '@/lib/commercialI18n';
import { Pressable } from 'react-native';

import {
  hasCommercialRecoveryIntent,
  clearCommercialRecoveryIntent,
} from '@/lib/commercialAuthIntent';


type CallbackView =
  | { state: 'checking' }
  | { state: 'error'; reason: AuthLinkFailure }
  | { state: 'verified' }
  | { state: 'recovery' }
  | { state: 'password-saved' };

export default function AuthCallbackScreen() {
  const router = useRouter();
  const copy = useCommercialCopy();
  useLanguage();
  const [view, setView] = useState<CallbackView>({ state: 'checking' });
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [isCommercial, setIsCommercial] = useState(
    Platform.OS === 'web' && typeof window !== 'undefined' && window.location.hostname === 'app.boulio.app'
  );

  useEffect(() => {
    setCommercialCallbackPresentation(isCommercial);

    return () => {
      setCommercialCallbackPresentation(false);
    };
  }, [isCommercial]);



  useEffect(() => {
    let active = true;
    const seen = new Set<string>();

    const apply = async (result: AuthCallbackResult) => {
      if (!active) {
        return;
      }
      if (result.status === 'error') {
        setView({ state: 'error', reason: result.reason });
        return;
      }
      try {
        const session = await getCurrentSession();
        const email = session?.user.email;

        if (email) {
          const commercial = result.recovery
            ? await hasCommercialRecoveryIntent(email)
            : Boolean(await getRegistrationDraft(email));

          if (active) setIsCommercial(current => current || commercial);
        }
      } catch {
        // Keep the existing consumer callback fallback.
      }

      if (!active) return;

      setView({ state: result.recovery ? 'recovery' : 'verified' });
    };

    const handle = (url: string | null) => {
      if (!active || !url || !hasAuthPayload(url) || seen.has(url)) {
        return false;
      }
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        try {
          if (new URL(url).origin !== window.location.origin) {
            return false;
          }
        } catch {
          return false;
        }
      }
      seen.add(url);
      stripAuthCallbackFromBrowser();
      void completeAuthCallback(url).then(apply);
      return true;
    };

    const fromQueue = handle(takeAuthCallbackUrl());
    const fromLocation = Platform.OS === 'web' && typeof window !== 'undefined'
      ? handle(window.location.href)
      : false;

    let subscription: { remove: () => void } | null = null;
    const onWebLocation = () => {
      handle(takeAuthCallbackUrl());
      handle(typeof window === 'undefined' ? null : window.location.href);
    };
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') {
        window.addEventListener('hashchange', onWebLocation);
        window.addEventListener('popstate', onWebLocation);
      }
      if (!fromQueue && !fromLocation) {
        setView({ state: 'error', reason: 'missing' });
      }
    } else {
      void Linking.getInitialURL().then((url) => {
        if (!active) {
          return;
        }
        if (!handle(url) && !fromQueue) {
          setView({ state: 'error', reason: 'missing' });
        }
      });
      subscription = Linking.addEventListener('url', (event) => {
        handle(event.url);
      });
    }

    return () => {
      active = false;
      subscription?.remove();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('hashchange', onWebLocation);
        window.removeEventListener('popstate', onWebLocation);
      }
    };
  }, []);

  const savePassword = async () => {
    setFormError(null);
    if (!isPasswordLongEnough(password)) {
      setFormError(t('passwordTooShort'));
      return;
    }
    if (password !== confirmPassword) {
      setFormError(t('passwordMismatch'));
      return;
    }

    setSaving(true);
    try {
      await updatePassword(password);
      setPassword('');
      setConfirmPassword('');
      setView({ state: 'password-saved' });
    } catch (error) {
      setFormError(error instanceof Error && error.message === 'PASSWORD_TOO_SHORT' ? t('passwordTooShort') : t('passwordUpdateFailed'));
    } finally {
      setSaving(false);
    }
  };

  const continueAfterAuthentication = async () => {
    if (Platform.OS === 'web' && view.state === 'verified' && getAgentInvitationToken()) {
      router.replace({ pathname: '/business/login', params: { invitation: '1' } });
      return;
    }
    if (isCommercial && view.state === 'password-saved') {
      await clearCommercialRecoveryIntent();
      router.replace('/business');
      return;
    }

    if (isCommercial && view.state === 'verified') {
      router.replace('/business/login');
      return;
    }

    if (view.state === 'error') {
      router.replace(isCommercial ? '/business/login' : '/login');
      return;
    }

    try {
      const session = await getCurrentSession();

      if (session?.user.email) {
        const draft = await getRegistrationDraft(
          session.user.email
        );

        if (draft) {
          router.replace('/business/login');
          return;
        }
      }
    } catch {
      // Preserve existing authentication fallback.
    }

    router.replace('/account');
  };

  const errorCopy = view.state === 'error'
    ? view.reason === 'expired'
      ? t('authLinkExpired')
      : view.reason === 'missing'
        ? t('authLinkInvalid')
        : t('authLinkInvalid')
    : null;

  if (isCommercial) {
    const recovery = view.state === 'recovery';
    const passwordSaved = view.state === 'password-saved';
    const success = view.state === 'verified' || passwordSaved;

    return (
      <BusinessLayout contentContainerStyle={styles.businessContainer}>
        <View style={styles.businessSheet}>

          <View style={styles.businessIllustration}>
            <SymbolView
              name={{
                ios: success ? 'checkmark.circle.fill' : 'lock.shield',
                android: success ? 'check_circle' : 'lock',
                web: success ? 'check_circle' : 'lock',
              }}
              size={72}
              tintColor={BusinessColors.primary}
            />
          </View>

          <Text accessibilityRole="header" style={BusinessStyles.title}>
            {passwordSaved
              ? copy.passwordChangedTitle
              : recovery
                ? copy.resetPassword
                : view.state === 'verified'
                  ? copy.emailConfirmedTitle
                  : view.state === 'error'
                    ? t('authLinkInvalid')
                    : t('checkingAuthLink')}
          </Text>

          {success && (
            <Text style={BusinessStyles.subtitle}>
              {passwordSaved
                ? copy.passwordChangedDescription
                : copy.emailConfirmedDescription}
            </Text>
          )}

          {recovery && (
            <>
              <Text style={BusinessStyles.subtitle}>
                {copy.passwordHint}
              </Text>

              {[
                {
                  label: copy.newPassword,
                  value: password,
                  change: setPassword,
                  visible: showPassword,
                  toggle: setShowPassword,
                },
                {
                  label: copy.confirmNewPassword,
                  value: confirmPassword,
                  change: setConfirmPassword,
                  visible: showConfirmPassword,
                  toggle: setShowConfirmPassword,
                },
              ].map((field, index) => (
                <View key={index} style={{ gap: 8 }}>
                  <Text style={styles.businessLabel}>
                    {field.label}
                  </Text>
                  <View style={styles.businessPasswordRow}>
                    <TextInput
                      value={field.value}
                      onChangeText={field.change}
                      accessibilityLabel={field.label}
                      secureTextEntry={!field.visible}
                      editable={!saving}
                      autoCapitalize="none"
                      autoCorrect={false}
                      spellCheck={false}
                      autoComplete="new-password"
                      textContentType="newPassword"
                      passwordRules="minlength: 12;"
                      style={styles.businessPasswordInput}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        field.visible
                          ? copy.hidePassword
                          : copy.showPassword
                      }
                      onPress={() => field.toggle(value => !value)}
                      style={styles.businessPasswordToggle}
                    >
                      <SymbolView
                        name={{
                          ios: field.visible ? 'eye.slash' : 'eye',
                          android: field.visible ? 'visibility_off' : 'visibility',
                          web: field.visible ? 'visibility_off' : 'visibility',
                        }}
                        size={22}
                        tintColor={BusinessColors.muted}
                      />
                    </Pressable>
                  </View>
                </View>
              ))}

              {formError && (
                <Text accessibilityRole="alert" style={styles.businessError}>
                  {formError}
                </Text>
              )}

              <Pressable
                accessibilityRole="button"
                disabled={saving || !password || !confirmPassword}
                onPress={() => void savePassword()}
                style={[
                  BusinessStyles.primaryButton,
                  (saving || !password || !confirmPassword) &&
                    BusinessStyles.secondaryButton,
                ]}
              >
                <Text style={
                  saving || !password || !confirmPassword
                    ? BusinessStyles.secondaryButtonText
                    : BusinessStyles.primaryButtonText
                }>
                  {saving ? copy.pleaseWait : copy.saveNewPassword}
                </Text>
              </Pressable>
            </>
          )}

          {view.state === 'error' && (
            <Text accessibilityRole="alert" style={styles.businessError}>
              {errorCopy}
            </Text>
          )}

          {(success || view.state === 'error') && (
            <Pressable
              accessibilityRole="button"
              style={BusinessStyles.primaryButton}
              onPress={() => {
                if (view.state === 'error') {
                  router.replace('/business/login');
                  return;
                }
                void continueAfterAuthentication();
              }}
            >
              <Text style={BusinessStyles.primaryButtonText}>
                {passwordSaved
                  ? copy.continueButton
                  : view.state === 'error'
                    ? copy.backToSignIn
                    : copy.signIn}
              </Text>
            </Pressable>
          )}

        </View>
      </BusinessLayout>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
      <View style={styles.sheet}>
        <Text accessibilityRole="header" style={styles.title}>{t('account')}</Text>
        {view.state === 'checking' ? <Text style={styles.subtitle}>{t('checkingAuthLink')}</Text> : null}
        {errorCopy ? <Text accessibilityRole="alert" style={styles.errorText}>{errorCopy}</Text> : null}
        {view.state === 'verified' ? <Text style={styles.messageText}>{t('emailConfirmed')}</Text> : null}
        {view.state === 'password-saved' ? <Text style={styles.messageText}>{t('passwordUpdated')}</Text> : null}
        {view.state === 'recovery' ? (
          <View style={styles.form}>
            <Text style={styles.subtitle}>{t('chooseNewPassword')}</Text>
            <View style={styles.field}>
              <Text style={styles.label}>{t('newPassword')}</Text>
              <TextInput
                accessibilityLabel={t('newPassword')}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="new-password"
                textContentType="newPassword"
                passwordRules="minlength: 12;"
                style={styles.input}
              />
            </View>
            <View style={styles.field}>
              <Text style={styles.label}>{t('confirmNewPassword')}</Text>
              <TextInput
                accessibilityLabel={t('confirmNewPassword')}
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="new-password"
                textContentType="newPassword"
                passwordRules="minlength: 12;"
                style={styles.input}
              />
            </View>
            {formError ? <Text accessibilityRole="alert" style={styles.errorText}>{formError}</Text> : null}
            <PrimaryButton
              label={t('saveNewPassword')}
              onPress={() => void savePassword()}
              disabled={saving || !password || !confirmPassword}
            />
          </View>
        ) : null}
        {view.state === 'verified' || view.state === 'password-saved' || view.state === 'error' ? (
          <PrimaryButton
            label={view.state === 'error' ? t('backToSignIn') : t('continue')}
            onPress={() => void continueAfterAuthentication()}
          />
        ) : null}
      </View>
    </ScrollView>
  );
}

function stripAuthCallbackFromBrowser() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    return;
  }
  if (!hasAuthPayload(window.location.href)) {
    return;
  }
  window.history.replaceState(window.history.state, '', '/auth/callback');
}

const styles = StyleSheet.create({
  businessContainer: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 48,
    backgroundColor: BusinessColors.white,
  },
  businessSheet: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    gap: 20,
  },
  businessIllustration: {
    width: 112,
    height: 112,
    borderRadius: 56,
    backgroundColor: BusinessColors.surface,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
  },
  businessLabel: {
    fontFamily: BusinessFonts.semiBold,
    color: BusinessColors.ink,
    fontSize: 14,
  },
  businessPasswordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: BusinessColors.border,
    borderRadius: 14,
    minHeight: 52,
  },
  businessPasswordInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 52,
    paddingHorizontal: 16,
    fontFamily: BusinessFonts.regular,
    fontSize: 16,
    color: BusinessColors.ink,
  },
  businessPasswordToggle: {
    width: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  businessError: {
    fontFamily: BusinessFonts.regular,
    color: BusinessColors.danger,
    textAlign: 'center',
    fontSize: 14,
  },

  container: {
    flexGrow: 1,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.xl,
    backgroundColor: Colors.light.background,
  },
  sheet: {
    width: '100%',
    maxWidth: Layout.readingMaxWidth,
    alignSelf: 'center',
    gap: Spacing.md,
    paddingVertical: Spacing.xxl,
  },
  title: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '600',
    color: Colors.light.text,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  form: {
    gap: Spacing.md,
  },
  field: {
    gap: Spacing.xs,
  },
  label: {
    fontSize: 15,
    lineHeight: 21,
    color: Colors.light.text,
    fontWeight: '600',
  },
  input: {
    minHeight: 50,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    paddingHorizontal: Spacing.md,
    paddingVertical: 12,
    fontSize: 16,
    color: Colors.light.text,
  },
  errorText: {
    color: Colors.light.danger,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  messageText: {
    color: Colors.light.success,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
});
