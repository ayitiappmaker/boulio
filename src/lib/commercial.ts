import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';

export type CommercialAccountType = 'retailer' | 'operator';

export type CommercialMembershipRole = 'owner' | 'agent';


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
  membership_role: CommercialMembershipRole;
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

  const { data: memberships, error: membershipError } =
    await supabase
      .from('commercial_memberships')
      .select('account_id, role')
      .eq('user_id', session.user.id)
      .eq('status', 'active');

  if (membershipError) {
    throw new Error('COMMERCIAL_MEMBERSHIPS_UNAVAILABLE');
  }

  const roles = new Map<string, CommercialMembershipRole>();

  for (const membership of memberships ?? []) {
    if (
      membership.role === 'owner' ||
      membership.role === 'agent'
    ) {
      roles.set(membership.account_id, membership.role);
    }
  }

  return (data ?? []).flatMap((account) => {
    const role = roles.get(account.id);

    if (!role) return [];

    return [{
      ...account,
      membership_role: role,
    } as CommercialAccount];
  });
}


export async function getActiveAgentCount(
  accountId: string
): Promise<number> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }

  const session = await getCurrentSession();

  if (!session) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  const { data: allowed, error: accessError } =
    await supabase.rpc('commercial_has_access', {
      p_account_id: accountId,
      p_owner_only: true,
    });

  if (accessError || allowed !== true) {
    throw new Error('COMMERCIAL_ACCESS_DENIED');
  }

  const { count, error } = await supabase
    .from('commercial_agents')
    .select('id', { count: 'exact', head: true })
    .eq('operator_account_id', accountId)
    .eq('status', 'active');

  if (error || count === null) {
    throw new Error('AGENT_COUNT_UNAVAILABLE');
  }

  return count;
}
