import { getCurrentSession } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import type {
  CommercialAgentCountry,
  CommercialAgentCurrency,
} from '@/lib/commercialAgentCountry';

export type AgentInvitation = {
  id: string;
  recipient_email: string;
  display_name: string;
  country: CommercialAgentCountry;
  operating_currency: CommercialAgentCurrency;
  created_at: string;
  expires_at: string;
  delivery_status: 'sending' | 'sent' | 'failed' | 'unknown';
};

export async function getAgentInvitations(accountId: string): Promise<{ items: AgentInvitation[]; pendingCount: number }> {
  if (!supabase) throw new Error('SERVICE_UNAVAILABLE');
  const { data, error } = await supabase.rpc('commercial_list_agent_invitations', { p_account_id: accountId });
  if (error || !data || !Array.isArray(data.items) || !Number.isInteger(data.pending_count)) {
    throw new Error('INVITATIONS_UNAVAILABLE');
  }
  return { items: data.items as AgentInvitation[], pendingCount: data.pending_count };
}

async function invoke(body: Record<string, unknown>) {
  if (!supabase) throw new Error('SERVICE_UNAVAILABLE');
  const session = await getCurrentSession();
  if (!session) throw new Error('AUTHENTICATION_REQUIRED');
  const { data, error } = await supabase.functions.invoke('commercial-agent-invitation', {
    body, headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (error || data?.ok !== true) {
    let failure = data;

    if (error?.context instanceof Response) {
      try {
        failure = await error.context.clone().json();
      } catch {
        // Preserve the generic error when no JSON response is available.
      }
    }

    const code =
      failure?.delivery === 'delivery_unknown' ||
      failure?.code === 'DELIVERY_STATE_UNKNOWN'
        ? 'DELIVERY_UNKNOWN'
        : failure?.delivery === 'failed'
          ? 'DELIVERY_FAILED'
          : failure?.code === 'INVITATION_UNAVAILABLE'
            ? 'INVITATION_UNAVAILABLE'
            : 'INVITATION_REQUEST_FAILED';

    throw new Error(code);
  }
  return data;
}

export async function createAgentInvitation(
  accountId: string,
  name: string,
  email: string,
  country: CommercialAgentCountry = 'US',
) {
  return invoke({ action: 'create', account_id: accountId, name, email, country });
}

export async function acceptAgentInvitation(token: string) {
  return invoke({ action: 'accept', token });
}
