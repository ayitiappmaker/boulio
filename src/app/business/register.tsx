import { useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  Linking,
  Platform,
  StyleSheet,
} from 'react-native';
import { useRouter } from 'expo-router';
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
  getCurrentSession,
  signUpWithEmailPassword,
  resendSignupConfirmation,
} from '@/lib/auth';
import { isPasswordLongEnough } from '@/lib/passwordPolicy';
import { createLoginSubmissionGate } from '@/lib/loginSubmissionGate';
import { CommercialSignupError } from '@/lib/commercialSignupOutcome';
import {
  RegistrationDiagnosticError,
  registrationStage,
  secureRegistrationRequestId,
} from '@/lib/commercialRegistrationDiagnostics';
import { registrationAction, protectedRegistration, confirmedRegistration } from '@/lib/commercialRegistrationRecovery';
import {
  createRegistrationRequestId,
  registerCommercialAccount,
  type CommercialAccountType,
} from '@/lib/commercial';
import {
  saveRegistrationDraft,
  getRegistrationDraftRecord,
  clearRegistrationDraft,
} from '@/lib/commercialRegistrationDraft';

export default function BusinessRegistrationScreen() {
  const router = useRouter();
  const copy = useCommercialCopy();

  const [accountType, setAccountType] =
    useState<CommercialAccountType>('retailer');

  const [businessName, setBusinessName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [verificationEmail, setVerificationEmail] = useState('');
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState('');
  const [retryAvailable, setRetryAvailable] = useState(false);
  const submissionGate = useRef(createLoginSubmissionGate());

  const handleResend = async () => {
    if (resending || !verificationEmail) return;
    setResending(true);
    setResendMessage('');
    try {
      await resendSignupConfirmation(verificationEmail, 'commercial');
      setResendMessage(copy.confirmationResent);
    } catch {
      setResendMessage(copy.confirmationResendFailed);
    } finally {
      setResending(false);
    }
  };

  const handleSubmit = async (explicitRetry = false) => {
    if (loading) return;

    setError('');
    setVerificationEmail('');
    setRetryAvailable(false);

    const normalizedEmail = email.trim().toLowerCase();

    if (!businessName.trim() || !normalizedEmail || !phone.trim()) {
      setError(copy.requiredFields);
      return;
    }

    if (!submissionGate.current.enter()) return;
    setLoading(true);

    try {
      let session = await registrationStage('REG-01', getCurrentSession);

      if (
        session &&
        session.user.email?.toLowerCase() !== normalizedEmail
      ) {
        throw new RegistrationDiagnosticError('REG-02');
      }

      const existing = await registrationStage('REG-03', () =>
        getRegistrationDraftRecord(normalizedEmail));
      const existingDraft = existing?.registration;

      const action = session ? 'proceed' : registrationAction(existing?.state ?? null, explicitRetry);
      if (action === 'awaiting') {
        setVerificationEmail(normalizedEmail);
        return;
      }
      if (action === 'recover') {
        setRetryAvailable(true);
        throw new Error('REGISTRATION_RECOVERY_REQUIRED');
      }

      const registration = session && existingDraft ? existingDraft : {
        request_id: existingDraft?.request_id ?? secureRegistrationRequestId(createRegistrationRequestId),
        account_type: accountType,
        business_name: businessName.trim(),
        contact_email: normalizedEmail,
        contact_phone: phone.trim(),
      };

      if (!session) {
        if (!isPasswordLongEnough(password)) {
          throw new Error(copy.passwordTooShort);
        }

        if (password !== confirmPassword) {
          throw new Error(copy.passwordMismatch);
        }
      }

      const protectedDraft = protectedRegistration(existing, registration);
      await registrationStage('REG-04', () =>
        saveRegistrationDraft(normalizedEmail, protectedDraft, 'in_progress'));

      if (!session) {
        try {
          session = await signUpWithEmailPassword(normalizedEmail, password, 'commercial');
        } catch (signupError) {
          await registrationStage('REG-07', () =>
            signupError instanceof CommercialSignupError
              ? saveRegistrationDraft(
                  normalizedEmail,
                  signupError.outcome === 'definite_failure' ? registration : protectedDraft,
                  signupError.outcome
                )
              : saveRegistrationDraft(normalizedEmail, protectedDraft, 'uncertain'));
          setRetryAvailable(true);
          throw new RegistrationDiagnosticError('REG-06');
        }
      }

      setPassword('');
      setConfirmPassword('');

      const confirmedDraft = confirmedRegistration(existing, registration);

      if (!session) {
        await registrationStage('REG-07', () =>
          saveRegistrationDraft(normalizedEmail, confirmedDraft, 'awaiting_verification'));
        setVerificationEmail(normalizedEmail);
        return;
      }

      if (
        session.user.email?.toLowerCase() !== normalizedEmail
      ) {
        throw new Error('Registration identity mismatch.');
      }

      await saveRegistrationDraft(normalizedEmail, confirmedDraft, 'awaiting_verification');
      await registerCommercialAccount(confirmedDraft);
      await clearRegistrationDraft(normalizedEmail);

      router.replace('/business');
    } catch (nextError) {
      setError(nextError instanceof RegistrationDiagnosticError
        ? `${copy.registrationDiagnostic[nextError.code]} (${nextError.code})`
        : nextError instanceof CommercialSignupError
        ? nextError.outcome === 'definite_failure' ? copy.signupFailedRetry : copy.signupUncertain
        : nextError instanceof Error && nextError.message === 'REGISTRATION_RECOVERY_REQUIRED'
          ? copy.unfinishedRegistrationRecovery
          : nextError instanceof Error && nextError.message === copy.passwordTooShort
            ? copy.passwordTooShort
            : nextError instanceof Error && nextError.message === copy.passwordMismatch
              ? copy.passwordMismatch
              : copy.signupFailedRetry);
    } finally {
      submissionGate.current.leave();
      setLoading(false);
    }
  };

  if (verificationEmail) {
    return (
      <BusinessLayout contentContainerStyle={styles.confirmationContainer}>
        <View style={styles.confirmationSheet}>

          <View style={styles.emailIllustration}>
            <SymbolView
              name={{
                ios: 'envelope',
                android: 'mail_outline',
                web: 'mail_outline',
              }}
              size={64}
              tintColor={BusinessColors.primary}
            />

            <View style={styles.successCheck}>
              <SymbolView
                name={{
                  ios: 'checkmark',
                  android: 'check',
                  web: 'check',
                }}
                size={19}
                tintColor="#FFFFFF"
              />
            </View>
          </View>

          <Text
            accessibilityRole="header"
            style={styles.title}
          >
            {copy.signupCongratulations}
          </Text>

          <Text style={styles.confirmationHeading}>
            {copy.signupAlmostReady}
          </Text>

          <Text style={styles.subtitle}>
            {copy.signupSuccessDescription}
          </Text>

          <View style={styles.emailBox}>
            <Text
              selectable
              style={styles.confirmationEmail}
            >
              {verificationEmail}
            </Text>
          </View>

          <Text style={styles.subtitle}>
            {copy.signupActivationInstructions}
          </Text>

          <PrimaryButton
            style={BusinessStyles.primaryButton}
            label={copy.goToSignIn}
            onPress={() => router.replace('/business/login')}
          />

          <Text style={styles.free}>
            {copy.checkSpamFolder}
          </Text>
          <Pressable accessibilityRole="button" disabled={resending} onPress={() => void handleResend()}>
            <Text style={styles.link}>{resending ? copy.pleaseWait : copy.resendConfirmation}</Text>
          </Pressable>
          {!!resendMessage && <Text accessibilityRole="alert" style={styles.free}>{resendMessage}</Text>}
          {Platform.OS === 'web' && <Pressable accessibilityRole="link" onPress={() => void Linking.openURL('https://boulio.app')}>
            <Text style={styles.link}>{copy.returnToWebsite}</Text>
          </Pressable>}

        </View>
      </BusinessLayout>
    );
  }

  return (
    <BusinessLayout contentContainerStyle={styles.container}>
      <View style={styles.sheet}>
        <Text style={styles.eyebrow}>{copy.business}</Text>

        <Text style={styles.title}>
          {copy.registerTitle}
        </Text>

        <Text style={styles.subtitle}>
          {copy.registerSubtitle}
        </Text>

        <View style={styles.accountTypes}>
          {(['retailer', 'operator'] as const).map((type) => (
            <Pressable
              key={type}
              accessibilityRole="radio"
              accessibilityState={{ checked: accountType === type }}
              disabled={loading}
              onPress={() => setAccountType(type)}
              style={[
                styles.typeCard,
                accountType === type && styles.selectedCard,
              ]}
            >
              <Text style={styles.typeTitle}>
                {type === 'retailer' ? copy.reseller : copy.operator}
              </Text>

              <Text style={styles.subtitle}>
                {type === 'retailer'
                  ? copy.resellerDescription
                  : copy.operatorDescription}
              </Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.label}>{copy.businessName}</Text>
        <TextInput
          style={styles.input}
          value={businessName}
          onChangeText={setBusinessName}
          editable={!loading}
          maxLength={200}
          accessibilityLabel={copy.businessName}
          placeholder={copy.businessName}
        />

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

        <Text style={styles.label}>{copy.phone}</Text>
        <TextInput
          style={styles.input}
          value={phone}
          onChangeText={setPhone}
          editable={!loading}
          keyboardType="phone-pad"
          maxLength={40}
          accessibilityLabel={copy.phone}
          placeholder={copy.phone}
        />

        <Text style={styles.label}>{copy.password}</Text>
        <View style={styles.passwordRow}>
          <TextInput
          style={styles.passwordInput}
          value={password}
          onChangeText={setPassword}
          editable={!loading}
          secureTextEntry={!showPassword}
          autoCapitalize="none"
          autoComplete="new-password"
          accessibilityLabel={copy.password}
          placeholder={copy.passwordHint}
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

        <Text style={styles.label}>{copy.confirmPassword}</Text>
        <View style={styles.passwordRow}>
          <TextInput
          style={styles.passwordInput}
          value={confirmPassword}
          onChangeText={setConfirmPassword}
          editable={!loading}
          secureTextEntry={!showConfirmPassword}
          autoCapitalize="none"
          autoComplete="new-password"
          accessibilityLabel={copy.confirmPassword}
          placeholder={copy.confirmPassword}
          onSubmitEditing={Platform.OS === 'web' ? () => void handleSubmit() : undefined}
        />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={showConfirmPassword ? copy.hidePassword : copy.showPassword}
            onPress={() => setShowConfirmPassword(value => !value)}
            style={styles.passwordToggle}
          >
            <SymbolView
              name={{
                ios: showConfirmPassword ? 'eye.slash' : 'eye',
                android: showConfirmPassword ? 'visibility_off' : 'visibility',
                web: showConfirmPassword ? 'visibility_off' : 'visibility',
              }}
              size={22}
              tintColor={BusinessColors.muted}
            />
          </Pressable>
        </View>

        {!!error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}

        {retryAvailable && <Pressable accessibilityRole="button" disabled={loading} onPress={() => void handleSubmit(true)}>
          <Text style={styles.link}>{copy.retrySignup}</Text>
        </Pressable>}



        <PrimaryButton
          style={BusinessStyles.primaryButton}
          label={loading ? copy.creatingAccount : copy.createAccount}
          onPress={() => void handleSubmit()}
          disabled={loading}
        />

        <Text style={styles.free}>
          {copy.freeRegistration}
        </Text>

        <Pressable
          accessibilityRole="button"
          onPress={() => router.replace('/business/login')}
          disabled={loading}
        >
          <Text style={styles.link}>
            {copy.alreadyRegistered}
          </Text>
        </Pressable>
        {Platform.OS === 'web' && <Pressable accessibilityRole="link" onPress={() => void Linking.openURL('https://boulio.app')}>
          <Text style={styles.link}>{copy.returnToWebsite}</Text>
        </Pressable>}
      </View>
    </BusinessLayout>
  );
}

const styles = StyleSheet.create({
  confirmationContainer: {
    flexGrow: 1,
    justifyContent: 'center',
    backgroundColor: BusinessColors.white,
    paddingHorizontal: 24,
    paddingVertical: 48,
  },
  confirmationSheet: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    gap: 20,
  },
  emailIllustration: {
    width: 112,
    height: 112,
    borderRadius: 56,
    backgroundColor: BusinessColors.surface,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  successCheck: {
    position: 'absolute',
    top: 12,
    right: 10,
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2,
    borderColor: BusinessColors.white,
    backgroundColor: BusinessColors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmationHeading: {
    fontSize: 20,
    lineHeight: 28,
    fontFamily: BusinessFonts.semiBold,
    color: BusinessColors.primary,
    textAlign: 'center',
  },
  emailBox: {
    backgroundColor: BusinessColors.surface,
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
  },
  confirmationEmail: {
    color: BusinessColors.primary,
    fontFamily: BusinessFonts.medium,
    fontSize: 16,
    textAlign: 'center',
  },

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
    gap: Spacing.sm,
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
  accountTypes: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginVertical: Spacing.md,
  },
  typeCard: {
    flex: 1,
    padding: Spacing.md,
    borderWidth: 1,
    borderColor: BusinessColors.border,
    borderRadius: Radius.lg,
    backgroundColor: BusinessColors.white,
    gap: Spacing.xs,
  },
  selectedCard: {
    borderColor: BusinessColors.primary,
    backgroundColor: BusinessColors.surface,
  },
  typeTitle: {
    fontSize: 17,
    fontFamily: BusinessFonts.bold,
    color: BusinessColors.ink,
  },
  label: {
    fontSize: 14,
    fontFamily: BusinessFonts.semiBold,
    color: BusinessColors.ink,
    marginTop: Spacing.xs,
  },
  input: BusinessStyles.input,
  error: {
    fontFamily: BusinessFonts.regular,
    color: BusinessColors.danger,
    fontSize: 14,
  },
  success: {
    fontFamily: BusinessFonts.regular,
    color: BusinessColors.primary,
    fontSize: 14,
  },
  free: {
    fontFamily: BusinessFonts.regular,
    textAlign: 'center',
    color: BusinessColors.muted,
    fontSize: 13,
  },
  link: {
    color: BusinessColors.primary,
    fontFamily: BusinessFonts.semiBold,
    textAlign: 'center',
    paddingVertical: 12,
  },
});
