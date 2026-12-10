import type { Session } from '@supabase/supabase-js';

export type GuestSessionClient = {
  getSession: () => Promise<Session | null>;
  signInAnonymously: () => Promise<Session>;
  signOut: () => Promise<void>;
};

let inflightGuestSession: Promise<Session> | null = null;

export function isAnonymousSession(session: Session | null | undefined) {
  return Boolean(session?.user?.id && session.user.is_anonymous);
}

export function isEmailConfirmedSession(session: Session | null | undefined) {
  return Boolean(session?.user && (session.user.email_confirmed_at ?? session.user.confirmed_at));
}

export function isAcceptableCustomerSession(session: Session | null | undefined): session is Session {
  if (!session?.user?.id) {
    return false;
  }
  if (session.user.is_anonymous) {
    return true;
  }
  return isEmailConfirmedSession(session);
}

export function shouldRejectUnconfirmedEmail(session: Session | null | undefined) {
  return Boolean(session?.user?.id) && !session?.user.is_anonymous && !isEmailConfirmedSession(session);
}

export function isRegisteredCustomerSession(session: Session | null | undefined) {
  return isAcceptableCustomerSession(session) && !session.user.is_anonymous;
}

export function shouldCreateGuestSessionForPayment(platform: string) {
  return platform === 'ios' || platform === 'android';
}

export function ensureAirtimeCustomerSession(client: GuestSessionClient): Promise<Session> {
  if (!inflightGuestSession) {
    inflightGuestSession = createAirtimeCustomerSession(client).finally(() => {
      inflightGuestSession = null;
    });
  }
  return inflightGuestSession;
}

async function createAirtimeCustomerSession(client: GuestSessionClient) {
  const existing = await client.getSession();
  if (isAcceptableCustomerSession(existing)) {
    return existing;
  }

  if (shouldRejectUnconfirmedEmail(existing)) {
    await client.signOut();
    throw new Error('EMAIL_NOT_CONFIRMED');
  }

  const created = await client.signInAnonymously();
  if (!isAcceptableCustomerSession(created) || !created.user.is_anonymous) {
    throw new Error('GUEST_SESSION_UNAVAILABLE');
  }
  return created;
}
