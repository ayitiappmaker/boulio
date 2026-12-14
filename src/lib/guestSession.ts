import type { Session } from '@supabase/supabase-js';

import { ensureAirtimeCustomerSession as ensureWithClient, type GuestSessionClient } from '@/lib/customerSession';
import { supabase } from '@/lib/supabase';
import { resetAnalyticsIdentity } from '@/lib/analytics';

export type { GuestSessionClient } from '@/lib/customerSession';

export function ensureAirtimeCustomerSession(client?: GuestSessionClient): Promise<Session> {
  return ensureWithClient(client ?? defaultGuestSessionClient());
}

function defaultGuestSessionClient(): GuestSessionClient {
  return {
    async getSession() {
      if (!supabase) {
        throw new Error('Supabase is not configured.');
      }
      const { data, error } = await supabase.auth.getSession();
      if (error) {
        throw new Error(error.message);
      }
      return data.session;
    },
    async signInAnonymously() {
      if (!supabase) {
        throw new Error('Supabase is not configured.');
      }
      const { data, error } = await supabase.auth.signInAnonymously();
      if (error || !data.session) {
        throw new Error(error?.message ?? 'GUEST_SESSION_UNAVAILABLE');
      }
      return data.session;
    },
    async signOut() {
      if (!supabase) {
        return;
      }
      const { error } = await supabase.auth.signOut();
      if (error) {
        throw new Error(error.message);
      }
      await resetAnalyticsIdentity();
    },
  };
}
