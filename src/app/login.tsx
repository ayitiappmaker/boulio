import { useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { PrimaryButton } from '@/components/PrimaryButton';
import { Colors, Layout, Radius, Spacing } from '@/constants/theme';
import { sendPasswordResetEmail, signInWithEmailPassword, signUpWithEmailPassword } from '@/lib/auth';
import { t, useLanguage } from '@/lib/i18n';
import { isPasswordLongEnough } from '@/lib/passwordPolicy';
import { getCommercialAccounts } from '@/lib/commercial';
import { getRegistrationDraft } from '@/lib/commercialRegistrationDraft';
import { resolveWebLoginDestination } from '@/lib/webLoginDestination';
import { createLoginSubmissionGate } from '@/lib/loginSubmissionGate';
import { getAgentInvitationToken } from '@/lib/commercialAgentInvitationIntent';

type AuthMode = 'signIn' | 'signUp' | 'resetPassword';

export default function LoginScreen() {
  const router = useRouter();
  const { mode: initialMode } = useLocalSearchParams<{ mode?: string }>();
  useLanguage();

  const [mode, setMode] = useState<AuthMode>(initialMode === 'signUp' ? 'signUp' : 'signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submissionGate = useRef(createLoginSubmissionGate());

  const handleSubmit = async () => {
    if (!email.trim() || (mode !== 'resetPassword' && !password) || !submissionGate.current.enter()) return;
    setLoading(true);
    setError(null);
    setMessage(null);

    try {
      if (mode === 'signUp') {
        if (!isPasswordLongEnough(password)) {
          setError(t('passwordTooShort'));
          return;
        }

        const session = await signUpWithEmailPassword(
          email.trim(), password,
          Platform.OS === 'web' && getAgentInvitationToken() ? 'commercial' : 'consumer'
        );
        if (session) {
          router.replace(Platform.OS === 'web' && getAgentInvitationToken() ? '/business/invite' : '/account');
          return;
        }

        setMessage(t('checkYourInbox'));
        return;
      }

      if (mode === 'resetPassword') {
        await sendPasswordResetEmail(email.trim());
        setMessage(t('checkYourInbox'));
        return;
      }

      const session = await signInWithEmailPassword(email.trim(), password);
      if (session) {
        if (Platform.OS !== 'web') {
          router.replace('/account');
          return;
        }

        if (getAgentInvitationToken()) {
          router.replace('/business/invite');
          return;
        }

        const draft = session.user.email
          ? await getRegistrationDraft(session.user.email)
          : null;
        const destination = await resolveWebLoginDestination(
          getCommercialAccounts,
          Boolean(draft),
        );
        router.replace(destination);
      }
    } catch (nextError) {
      if (nextError instanceof Error && nextError.message === 'EMAIL_NOT_CONFIRMED') {
        setError(t('emailNotConfirmed'));
      } else if (nextError instanceof Error && nextError.message === 'PASSWORD_TOO_SHORT') {
        setError(t('passwordTooShort'));
      } else if (nextError instanceof Error && nextError.message === 'ACCOUNT_LOOKUP_UNAVAILABLE') {
        setError(t('accountLookupUnavailable'));
      } else {
        setError(nextError instanceof Error ? nextError.message : t('useSupabaseEmailAndPassword'));
      }
    } finally {
      submissionGate.current.leave();
      setLoading(false);
    }
  };

  const submitLabel = mode === 'signUp' ? t('signUp') : mode === 'resetPassword' ? t('resetPassword') : t('signIn');
  const title = mode === 'signUp' ? t('signUp') : mode === 'resetPassword' ? t('resetPassword') : t('signIn');
  const changeMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError(null);
    setMessage(null);
  };

  return (
    <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
      <View style={styles.sheet}>
        <View style={styles.topRow}>
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          <Pressable accessibilityLabel={t('close')} accessibilityRole="button" onPress={() => {
            if (Platform.OS === 'web' && typeof window !== 'undefined') {
              window.location.assign('https://boulio.app');
            } else {
              router.back();
            }
          }} style={styles.closeButton}>
            <Text style={styles.closeGlyph}>×</Text>
          </Pressable>
        </View>

        <Text style={styles.subtitle}>
          {mode === 'signUp'
            ? t('signUpPrompt')
            : mode === 'resetPassword'
              ? t('resetPasswordPrompt')
              : t('signInToContinue')}
        </Text>

        <View style={styles.form}>
          <View style={styles.field}>
            <Text style={styles.label}>{t('email')}</Text>
            <TextInput
              accessibilityLabel={t('email')}
              value={email}
              onChangeText={setEmail}
              placeholder={t('email')}
              placeholderTextColor={Colors.light.textTertiary}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              textContentType="emailAddress"
              style={styles.input}
            />
          </View>
          {mode !== 'resetPassword' ? (
            <View style={styles.field}>
              <Text style={styles.label}>{t('password')}</Text>
              <TextInput
                accessibilityLabel={t('password')}
                value={password}
                onChangeText={setPassword}
                placeholder={t('password')}
                placeholderTextColor={Colors.light.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete={mode === 'signUp' ? 'new-password' : 'current-password'}
                secureTextEntry
                textContentType={mode === 'signUp' ? 'newPassword' : 'password'}
                passwordRules={mode === 'signUp' ? 'minlength: 12;' : undefined}
                onSubmitEditing={Platform.OS === 'web' && (mode === 'signIn' || mode === 'signUp') ? () => void handleSubmit() : undefined}
                style={styles.input}
              />
            </View>
          ) : null}
        </View>

        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        {message ? <Text style={styles.messageText}>{message}</Text> : null}

        <PrimaryButton
          label={submitLabel}
          onPress={handleSubmit}
          disabled={!email.trim() || (mode !== 'resetPassword' && !password) || loading}
          style={styles.primaryButton}
        />

        <View style={styles.links}>
          {mode === 'signIn' ? (
            <>
              <View style={styles.inlinePrompt}>
                <Text style={styles.helper}>{t('newHere')}</Text>
                <Pressable accessibilityRole="button" onPress={() => {
                  if (Platform.OS === 'web' && typeof window !== 'undefined') {
                    window.location.assign('/register-choice');
                  } else {
                    router.push('/register-choice');
                  }
                }} style={styles.linkButton}>
                  <Text style={styles.link}>{t('signUp')}</Text>
                </Pressable>
              </View>
              <Pressable accessibilityRole="button" onPress={() => changeMode('resetPassword')} style={styles.linkButton}>
                <Text style={styles.link}>{t('resetPassword')}</Text>
              </Pressable>
            </>
          ) : (
            <Pressable accessibilityRole="button" onPress={() => changeMode('signIn')} style={styles.linkButton}>
              <Text style={styles.link}>{t('backToSignIn')}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.xl,
    justifyContent: 'flex-start',
    backgroundColor: Colors.light.background,
  },
  sheet: {
    width: '100%',
    maxWidth: Layout.readingMaxWidth,
    alignSelf: 'center',
    gap: Spacing.md,
    paddingVertical: Spacing.xxl,
    backgroundColor: Colors.light.surface,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  title: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '600',
    color: Colors.light.text,
  },
  closeButton: {
    width: Layout.minTouchTarget,
    height: Layout.minTouchTarget,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.light.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.surface,
  },
  closeGlyph: {
    fontSize: 20,
    lineHeight: 20,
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
  primaryButton: {
    alignSelf: 'stretch',
  },
  links: {
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  inlinePrompt: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  helper: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  link: {
    fontSize: 15,
    lineHeight: 21,
    color: Colors.light.primary,
    fontWeight: '600',
  },
  linkButton: {
    minHeight: Layout.minTouchTarget,
    justifyContent: 'center',
  },
});
