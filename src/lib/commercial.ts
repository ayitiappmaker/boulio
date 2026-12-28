import {
  isCommercialAgentCountry,
  getCommercialAgentCurrency,
} from '@/lib/commercialAgentCountry';
import type {
  CommercialAgentCountry,
  CommercialAgentCurrency,
} from '@/lib/commercialAgentCountry';

import { validateCommercialCatalog } from './commercialCatalogValidation';
import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';
import { getAgentInvitations } from '@/lib/commercialAgentInvitations';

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
  agent_id?: string;
  agent_display_name?: string;
  agent_country?: CommercialAgentCountry;
  agent_operating_currency?: CommercialAgentCurrency;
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
      .select('id, account_id, role')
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

  const agentIdentities = new Map<string, {
    id: string;
    display_name: string;
    country: CommercialAgentCountry;
    operating_currency: CommercialAgentCurrency;
  }>();

  const agentMemberships = (memberships ?? []).filter(
    membership => membership.role === 'agent'
  );

  if (agentMemberships.length > 0) {
    const { data: agents, error: agentError } = await supabase
      .from('commercial_agents')
      .select('id, membership_id, display_name, country, operating_currency')
      .in('membership_id', agentMemberships.map(m => m.id))
      .eq('status', 'active');

    if (agentError) {
      throw new Error('COMMERCIAL_AGENT_IDENTITY_UNAVAILABLE');
    }

    for (const agent of agents ?? []) {
      if (
        typeof agent.id !== 'string' || !agent.id ||
        !isCommercialAgentCountry(agent.country) ||
        agent.operating_currency !== getCommercialAgentCurrency(agent.country)
      ) {
        throw new Error('COMMERCIAL_AGENT_IDENTITY_UNAVAILABLE');
      }

      agentIdentities.set(agent.membership_id, {
        id: agent.id,
        display_name: agent.display_name,
        country: agent.country,
        operating_currency: agent.operating_currency,
      });
    }
  }

  return (data ?? []).flatMap((account) => {
    const role = roles.get(account.id);

    if (!role) return [];

    const identity = role === 'agent'
      ? agentIdentities.get(
          agentMemberships.find(m => m.account_id === account.id)?.id ?? ''
        )
      : undefined;

    return [{
      ...account,
      membership_role: role,
      agent_id: identity?.id,
      agent_display_name: identity?.display_name,
      agent_country: identity?.country,
      agent_operating_currency: identity?.operating_currency,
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

export type CommercialAgent = {
  id: string;
  display_name: string;
  country: CommercialAgentCountry;
  operating_currency: CommercialAgentCurrency;
  status: 'active' | 'pending' | 'suspended';
  created_at: string;
};

export async function setCommercialAgentCountry(
  accountId: string,
  agentId: string,
  country: CommercialAgentCountry,
): Promise<CommercialAgentCurrency> {
  if (!supabase) throw new Error('Supabase is not configured.');

  if (!isCommercialAgentCountry(country)) {
    throw new Error('INVALID_AGENT_COUNTRY');
  }

  const currency = getCommercialAgentCurrency(country);

  const { data, error } = await supabase.rpc(
    'commercial_set_agent_country',
    {
      p_account_id: accountId,
      p_agent_id: agentId,
      p_country: country,
    },
  );

  if (
    error ||
    !data ||
    data.agent_id !== agentId ||
    data.country !== country ||
    data.operating_currency !== currency
  ) {
    throw new Error('AGENT_COUNTRY_UPDATE_FAILED');
  }

  return currency;
}

export async function setCommercialAgentStatus(
  accountId: string,
  agentId: string,
  status: 'active' | 'suspended',
): Promise<'active' | 'suspended'> {
  if (!supabase) throw new Error('Supabase is not configured.');

  const { data, error } = await supabase.rpc(
    'commercial_set_agent_status',
    {
      p_account_id: accountId,
      p_agent_id: agentId,
      p_status: status,
    },
  );

  if (error || data !== status) {
    throw new Error('AGENT_STATUS_UPDATE_FAILED');
  }

  return status;
}

export async function getCommercialAgents(accountId: string, page: number) {
  if (!supabase) throw new Error('Supabase is not configured.');
  if (!Number.isSafeInteger(page) || page < 0) throw new Error('INVALID_AGENT_PAGE');

  const { data: allowed, error: accessError } = await supabase.rpc(
    'commercial_has_access',
    { p_account_id: accountId, p_owner_only: true }
  );
  if (accessError || allowed !== true) throw new Error('COMMERCIAL_ACCESS_DENIED');

  const { data: account, error: accountError } = await supabase
    .from('commercial_accounts')
    .select('account_type')
    .eq('id', accountId)
    .single();
  if (accountError || account?.account_type !== 'operator') {
    throw new Error('COMMERCIAL_ACCESS_DENIED');
  }

  const base = () => supabase!
    .from('commercial_agents')
    .select('id', { count: 'exact', head: true })
    .eq('operator_account_id', accountId);
  const [totalResult, activeResult, pendingResult, suspendedResult, listResult, invitationResult] = await Promise.all([
    base(),
    base().eq('status', 'active'),
    base().eq('status', 'pending'),
    base().eq('status', 'suspended'),
    supabase.from('commercial_agents')
      .select('id, display_name, status, created_at, country, operating_currency')
      .eq('operator_account_id', accountId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(page * 25, page * 25 + 24),
    getAgentInvitations(accountId),
  ]);
  if ([totalResult, activeResult, pendingResult, suspendedResult, listResult].some(result => result.error)) {
    throw new Error('AGENTS_UNAVAILABLE');
  }
  return {
    items: (listResult.data ?? []) as CommercialAgent[],
    total: totalResult.count ?? 0,
    active: activeResult.count ?? 0,
    pending: pendingResult.count ?? 0,
    suspended: suspendedResult.count ?? 0,
    invitations: invitationResult.items,
    pendingInvitationCount: invitationResult.pendingCount,
  };
}

export type CommercialRecipientBenefit = {
  type: string;
  unit: string;
  unit_type: string;
  amount: {
    base: number;
    promotion_bonus: number;
    total_excluding_tax: number;
    total_including_tax: number;
  };
};

export type CommercialCatalogProduct = {
  product_id: string;
  carrier: 'Digicel' | 'Natcom';
  product_type: 'airtime' | 'data';
  product_name: string;
  recipient_benefits: CommercialRecipientBenefit[];
  purchase_price_usd: number | null;
  selling_price_usd: number;
  gross_profit_usd: number | null;
  gross_margin_percent: number | null;
  operator_gross_profit_usd?: number;
};

export type CommercialCatalog = {
  account_id: string;
  membership_role: CommercialMembershipRole;
  currency: 'USD';
  products: CommercialCatalogProduct[];
};

export async function getCommercialCatalog(
  accountId: string
): Promise<CommercialCatalog> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }

  const session = await getCurrentSession();

  if (!session) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  const { data, error } = await supabase.rpc(
    'commercial_get_catalog',
    { p_account_id: accountId }
  );

  if (error) {
    throw new Error('COMMERCIAL_CATALOG_UNAVAILABLE');
  }

  if (!validateCommercialCatalog(data, accountId)) {
    throw new Error('INVALID_COMMERCIAL_CATALOG');
  }

  return data;
}
