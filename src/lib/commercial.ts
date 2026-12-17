import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';

export type CommercialAccountType = 'retailer' | 'operator';

export type CommercialRegistration = {
  request_id: string;
  account_type: CommercialAccountType;
  business_name: string;
  contact_email: string;
  contact_phone?: string;
};

export type CommercialAccount = {
  id: string;
  account_type: CommercialAccountType;
  business_name: string;
  status: 'active';
  currency: string;
};

export function createRegistrationRequestId(): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error('Secure registration is unavailable.');
  }

  return globalThis.crypto.randomUUID();
}

export async function registerCommercialAccount(
  registration: CommercialRegistration
): Promise<string> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }

  const session = await getCurrentSession();

  if (!session) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  const { data, error } = await supabase.functions.invoke(
    'commercial-registration',
    {
      body: registration,
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    }
  );

  if (error) {
    throw new Error(
      'Registration could not be completed. Please retry.'
    );
  }

  if (
    data?.ok !== true ||
    typeof data.account_id !== 'string'
  ) {
    throw new Error('REGISTRATION_UNCONFIRMED');
  }

  return data.account_id;
}

export async function getCommercialAccounts():
  Promise<CommercialAccount[]> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }

  const session = await getCurrentSession();

  if (!session) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  const { data, error } = await supabase
    .from('commercial_accounts')
    .select('id, account_type, business_name, status, currency')
    .eq('status', 'active')
    .order('created_at', { ascending: true });

  if (error) {
    throw new Error('COMMERCIAL_ACCOUNTS_UNAVAILABLE');
  }

  return (data ?? []) as CommercialAccount[];
}
