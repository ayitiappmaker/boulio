import { Platform } from 'react-native';
import type { Session } from '@supabase/supabase-js';

import {
  failureReason,
  isAuthCallbackUrl,
  isRecoveryType,
  parseAuthCallback,
  PRODUCTION_AUTH_CALLBACK_URL,
  selectAuthRedirectUrl,
  type AuthLinkFailure,
} from '@/lib/authCallbackUrl';
import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
import { isAcceptableCustomerSession, isEmailConfirmedSession } from '@/lib/customerSession';
import { isPasswordLongEnough, isPasswordTooShortMessage } from '@/lib/passwordPolicy';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { prepareAnalyticsIdentity, resetAnalyticsIdentity, trackAccountRegistered, trackAccountVerified } from '@/lib/analytics';
import { CommercialSignupError, classifyCommercialSignupFailure } from '@/lib/commercialSignupOutcome';

export { PRODUCTION_AUTH_CALLBACK_URL };

export type AuthCallbackResult =
  | { status: 'verified'; recovery: boolean }
  | { status: 'error'; reason: AuthLinkFailure };

export function getAuthRedirectUrl(flow: 'consumer' | 'commercial' = 'consumer'): string {
  const webOrigin =
    Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : null;
  return selectAuthRedirectUrl(readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_URL'), webOrigin, flow);
}

export function isEmailVerified(session: Session): boolean {
  return isEmailConfirmedSession(session);
}

export async function getCurrentSession(): Promise<Session | null> {
  if (!isSupabaseConfigured || !supabase) {
    return null;
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) {
    throw new Error(error.message);
  }

  const session = data.session ?? null;
  if (!session) {
    return null;
  }

  if (isAcceptableCustomerSession(session)) {
    return session;
  }

  await supabase.auth.signOut();
  await resetAnalyticsIdentity();
  return null;
}

export function subscribeToSessionChanges(onChange: (session: Session | null) => void) {
  if (!isSupabaseConfigured || !supabase) {
    return () => undefined;
  }

  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    if (session && !isAcceptableCustomerSession(session)) {
      onChange(null);
      return;
    }
    onChange(session);
  });

  return () => data.subscription.unsubscribe();
}

export async function signInWithEmailPassword(email: string, password: string) {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    throw authFailure(error.message);
  }

  if (data.session && !isEmailVerified(data.session)) {
    await supabase.auth.signOut();
    await resetAnalyticsIdentity();
    throw new Error('EMAIL_NOT_CONFIRMED');
  }

  if (data.session) await prepareAnalyticsIdentity(data.session);
  return data.session ?? null;
}

export async function signUpWithEmailPassword(email: string, password: string, flow: 'consumer' | 'commercial' = 'consumer') {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }

  if (!isPasswordLongEnough(password)) {
    throw new Error('PASSWORD_TOO_SHORT');
  }

  let response;
  try {
    response = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: getAuthRedirectUrl(flow) },
    });
  } catch (error) {
    if (flow === 'commercial') throw new CommercialSignupError('uncertain');
    throw error;
  }
  const { data, error } = response;

  if (error) {
    if (flow === 'commercial') throw new CommercialSignupError(classifyCommercialSignupFailure(error.status));
    throw passwordPolicyError(error.message);
  }

  if (flow === 'commercial' && (!data.user?.id || !data.user.identities?.length)) {
    throw new CommercialSignupError('uncertain');
  }

  // Supabase may return an obfuscated user for an existing email. An identity
  // confirms this response represents a newly registered account.
  if (data.user?.id && data.user.identities?.length) {
    trackAccountRegistered(data.user.id);
    if (data.session && isEmailVerified(data.session)) trackAccountVerified(data.user.id);
  }

  if (data.session && !isEmailVerified(data.session)) {
    await supabase.auth.signOut();
    return null;
  }

  return data.session ?? null;
}

export async function resendSignupConfirmation(email: string, flow: 'consumer' | 'commercial' = 'consumer') {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo: getAuthRedirectUrl(flow) },
  });
  if (error) throw new Error(error.message);
}

export async function sendPasswordResetEmail(email: string) {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }

  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: getAuthRedirectUrl(),
  });
  if (error) {
    throw new Error(error.message);
  }
}

export async function updatePassword(password: string) {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }

  if (!isPasswordLongEnough(password)) {
    throw new Error('PASSWORD_TOO_SHORT');
  }

  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    if (isPasswordTooShortMessage(error.message)) {
      throw new Error('PASSWORD_TOO_SHORT');
    }
    throw new Error('PASSWORD_UPDATE_FAILED');
  }
}

let lastCallbackUrl: string | null = null;
let lastCallbackResult: Promise<AuthCallbackResult> | null = null;

export function completeAuthCallback(rawUrl: string): Promise<AuthCallbackResult> {
  if (lastCallbackUrl === rawUrl && lastCallbackResult) {
    return lastCallbackResult;
  }
  lastCallbackUrl = rawUrl;
  lastCallbackResult = finishAuthCallback(rawUrl);
  return lastCallbackResult;
}

async function finishAuthCallback(rawUrl: string): Promise<AuthCallbackResult> {
  if (!isSupabaseConfigured || !supabase) {
    return { status: 'error', reason: 'invalid' };
  }

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    try {
      if (new URL(rawUrl).origin !== window.location.origin) {
        return { status: 'error', reason: 'invalid' };
      }
    } catch {
      return { status: 'error', reason: 'invalid' };
    }
  }

  const parsed = parseAuthCallback(rawUrl);
  if (parsed.kind === 'error') {
    return { status: 'error', reason: parsed.reason };
  }

  if (parsed.kind === 'token_hash') {
    const { data, error } = await supabase.auth.verifyOtp({
      token_hash: parsed.tokenHash,
      type: parsed.otpType,
    });
    if (error || !data.session || !isEmailVerified(data.session)) {
      if (data.session) {
        await supabase.auth.signOut();
      }
      return { status: 'error', reason: failureReason(error?.code, error?.message) };
    }
    if (parsed.otpType === 'signup') trackAccountVerified(data.session.user.id);
    return { status: 'verified', recovery: isRecoveryType(parsed.otpType) };
  }

  if (parsed.kind === 'code') {
    const { data, error } = await supabase.auth.exchangeCodeForSession(parsed.code);
    if (error || !data.session || !isEmailVerified(data.session)) {
      if (data.session) {
        await supabase.auth.signOut();
      }
      return { status: 'error', reason: failureReason(error?.code, error?.message) };
    }
    if (parsed.type === 'signup') trackAccountVerified(data.session.user.id);
    return { status: 'verified', recovery: isRecoveryType(parsed.type) };
  }

  const { data, error } = await supabase.auth.setSession({
    access_token: parsed.accessToken,
    refresh_token: parsed.refreshToken,
  });
  if (error || !data.session || !isEmailVerified(data.session)) {
    if (data.session) {
      await supabase.auth.signOut();
    }
    return { status: 'error', reason: failureReason(error?.code, error?.message) };
  }

  if (parsed.type === 'signup') trackAccountVerified(data.session.user.id);
  return { status: 'verified', recovery: isRecoveryType(parsed.type) };
}

export async function signOut() {
  if (!isSupabaseConfigured || !supabase) {
    return;
  }

  const { error } = await supabase.auth.signOut();
  if (error) {
    throw new Error(error.message);
  }
  await resetAnalyticsIdentity();
}

function authFailure(message: string) {
  if (/email not confirmed/i.test(message)) {
    return new Error('EMAIL_NOT_CONFIRMED');
  }
  return new Error(message);
}

function passwordPolicyError(message: string) {
  if (isPasswordTooShortMessage(message)) {
    return new Error('PASSWORD_TOO_SHORT');
  }
  return new Error(message);
}
