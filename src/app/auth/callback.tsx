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

type CallbackView =
  | { state: 'checking' }
  | { state: 'error'; reason: AuthLinkFailure }
  | { state: 'verified' }
  | { state: 'recovery' }
  | { state: 'password-saved' };

export default function AuthCallbackScreen() {
  const router = useRouter();
  useLanguage();
  const [view, setView] = useState<CallbackView>({ state: 'checking' });
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    const seen = new Set<string>();

    const apply = (result: AuthCallbackResult) => {
      if (!active) {
        return;
      }
      if (result.status === 'error') {
        setView({ state: 'error', reason: result.reason });
        return;
      }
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

  const errorCopy = view.state === 'error'
    ? view.reason === 'expired'
      ? t('authLinkExpired')
      : view.reason === 'missing'
        ? t('authLinkInvalid')
        : t('authLinkInvalid')
    : null;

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
            onPress={() => router.replace(view.state === 'error' ? '/login' : '/account')}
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
