import { useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  Linking,
  Platform,
} from 'react-native';
import { useRouter } from 'expo-router';
import {
  saveCommercialRecoveryIntent,
} from '@/lib/commercialAuthIntent';

import { SymbolView } from 'expo-symbols';

import {
  BusinessColors,
  BusinessFonts,
  BusinessStyles,
} from '@/components/business/businessTheme';
import { useCommercialCopy } from '@/lib/commercialI18n';
import { BusinessLayout } from '@/components/business/BusinessLayout';
import { PrimaryButton } from '@/components/PrimaryButton';
import { Radius, Spacing } from '@/constants/theme';
import {
  signInWithEmailPassword,
  sendPasswordResetEmail,
  resendSignupConfirmation,
} from '@/lib/auth';
import {
  registerCommercialAccount,
} from '@/lib/commercial';
import {
  getRegistrationDraft,
  clearRegistrationDraft,
} from '@/lib/commercialRegistrationDraft';
import { createLoginSubmissionGate } from '@/lib/loginSubmissionGate';

export default function BusinessLoginScreen() {
  const router = useRouter();
  const copy = useCommercialCopy();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetMode, setResetMode] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const submissionGate = useRef(createLoginSubmissionGate());

  const handleResend = async () => {
    if (loading || !needsConfirmation) return;
    setLoading(true);
    setMessage('');
    try {
      await resendSignupConfirmation(email.trim().toLowerCase(), 'commercial');
      setMessage(copy.confirmationResent);
    } catch {
      setError(copy.confirmationResendFailed);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async () => {
    if (loading || !email.trim() || (!resetMode && !password) || !submissionGate.current.enter()) return;

    setLoading(true);
    setError('');
    setMessage('');
    setNeedsConfirmation(false);

    try {
      const normalizedEmail = email.trim().toLowerCase();

      if (resetMode) {
        await saveCommercialRecoveryIntent(normalizedEmail);
        await sendPasswordResetEmail(normalizedEmail);
        setMessage(copy.resetSent);
        return;
      }

      const session = await signInWithEmailPassword(
        normalizedEmail,
        password
      );

      setPassword('');

      if (!session || !session.user.email) {
        throw new Error('Unable to sign in.');
      }

      const draft = await getRegistrationDraft(
        session.user.email
      );

      if (draft) {
        await registerCommercialAccount(draft);
        await clearRegistrationDraft(session.user.email);
      }

      router.replace('/business');

    } catch (nextError) {
      if (
        nextError instanceof Error &&
        nextError.message === 'EMAIL_NOT_CONFIRMED'
      ) {
        setError(copy.verifyEmail);
        setNeedsConfirmation(true);
      } else {
        setError(
          nextError instanceof Error && /invalid login credentials/i.test(nextError.message)
            ? copy.invalidLoginCredentials
            : nextError instanceof Error
            ? nextError.message
            : 'Unable to sign in. Please retry.'
        );
      }
    } finally {
      submissionGate.current.leave();
      setLoading(false);
    }
  };

  const changeMode = (reset: boolean) => {
    setResetMode(reset);
    setPassword('');
    setError('');
    setMessage('');
    setNeedsConfirmation(false);
  };

  return (
    <BusinessLayout contentContainerStyle={styles.container}>
      <View style={styles.sheet}>
        <Text style={styles.eyebrow}>{copy.business}</Text>

        <Text style={styles.title}>
          {resetMode ? copy.resetPassword : copy.welcomeBack}
        </Text>

        <Text style={styles.subtitle}>
          {resetMode
            ? copy.resetSubtitle
            : copy.loginSubtitle}
        </Text>

        <Text style={styles.label}>{copy.email}</Text>

        <TextInput
          style={styles.input}
          value={email}
          onChangeText={setEmail}
          editable={!loading}
          autoCapitalize="none"
          keyboardType="email-address"
          autoComplete="email"
          accessibilityLabel={copy.email}
          placeholder="you@example.com"
        />

        {!resetMode && (
          <>
            <Text style={styles.label}>{copy.password}</Text>

            <View style={styles.passwordRow}>
          <TextInput
              style={styles.passwordInput}
              value={password}
              onChangeText={setPassword}
              editable={!loading}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoComplete="current-password"
              onSubmitEditing={Platform.OS === 'web' ? () => void handleSubmit() : undefined}
              accessibilityLabel={copy.password}
              placeholder={copy.password}
            />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={showPassword ? copy.hidePassword : copy.showPassword}
            onPress={() => setShowPassword(value => !value)}
            style={styles.passwordToggle}
          >
            <SymbolView
              name={{
                ios: showPassword ? 'eye.slash' : 'eye',
                android: showPassword ? 'visibility_off' : 'visibility',
                web: showPassword ? 'visibility_off' : 'visibility',
              }}
              size={22}
              tintColor={BusinessColors.muted}
            />
          </Pressable>
        </View>
          </>
        )}

        {!!error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}

        {!!message && (
          <Text style={styles.success}>{message}</Text>
        )}

        {needsConfirmation && !resetMode && <Pressable accessibilityRole="button" disabled={loading} onPress={() => void handleResend()}>
          <Text style={styles.link}>{copy.resendConfirmation}</Text>
        </Pressable>}

        <PrimaryButton
          style={[
            BusinessStyles.primaryButton,
            (
              loading ||
              !email.trim() ||
              (!resetMode && !password)
            ) && {
              backgroundColor: BusinessColors.secondary,
            },
          ]}
          label={
            loading
              ? copy.pleaseWait
              : resetMode
                ? copy.sendResetLink
                : copy.signIn
          }
          onPress={() => void handleSubmit()}
          disabled={
            loading ||
            !email.trim() ||
            (!resetMode && !password)
          }
        />

        <Pressable
          accessibilityRole="button"
          disabled={loading}
          onPress={() => changeMode(!resetMode)}
        >
          <Text style={styles.link}>
            {resetMode ? copy.backToSignIn : copy.forgotPassword}
          </Text>
        </Pressable>

        {!resetMode && (
          <Pressable
            accessibilityRole="button"
            disabled={loading}
            onPress={() => router.replace('/business/register')}
          >
            <View style={BusinessStyles.secondaryButton}>
              <Text style={BusinessStyles.secondaryButtonText}>
                {copy.createAccount}
              </Text>
            </View>
          </Pressable>
        )}
        {Platform.OS === 'web' && <Pressable accessibilityRole="link" onPress={() => void Linking.openURL('https://boulio.app')}>
          <Text style={styles.link}>{copy.returnToWebsite}</Text>
        </Pressable>}

      </View>
    </BusinessLayout>
  );
}

const styles = StyleSheet.create({
  passwordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    borderWidth: 1,
    borderColor: BusinessColors.border,
    borderRadius: 14,
    backgroundColor: BusinessColors.white,
  },
  passwordInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 52,
    paddingHorizontal: 16,
    fontFamily: BusinessFonts.regular,
    fontSize: 16,
    color: BusinessColors.ink,
  },
  passwordToggle: {
    width: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },

  container: {
    flexGrow: 1,
    backgroundColor: BusinessColors.white,
    padding: Spacing.lg,
  },
  sheet: {
    width: '100%',
    maxWidth: 390,
    alignSelf: 'center',
    gap: Spacing.md,
    paddingVertical: Spacing.xl,
  },
  eyebrow: {
    color: BusinessColors.primary,
    fontSize: 12,
    fontFamily: BusinessFonts.bold,
    letterSpacing: 2,
    textAlign: 'center',
  },
  title: BusinessStyles.title,
  subtitle: BusinessStyles.subtitle,
  label: {
    fontSize: 14,
    fontFamily: BusinessFonts.semiBold,
    color: BusinessColors.ink,
  },
  input: BusinessStyles.input,
  error: {
    fontFamily: BusinessFonts.regular,
    fontSize: 14,
    color: BusinessColors.danger,
  },
  success: {
    fontFamily: BusinessFonts.regular,
    fontSize: 14,
    color: BusinessColors.primary,
  },
  link: {
    color: BusinessColors.primary,
    fontFamily: BusinessFonts.semiBold,
    textAlign: 'center',
    paddingVertical: 12,
  },
});
