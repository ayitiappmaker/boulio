import { supabase } from '@/lib/supabase';

export type AgentCreditDirection = 'allocate' | 'reclaim';

export type CommercialAgentWalletBalance = {
  agent_id: string;
  currency: 'USD';
  available_cents: number;
  reserved_cents: number;
  deficit_cents: number;
};

export type AgentCreditTransfer = {
  accountId: string;
  agentId: string;
  operationId: string;
  direction: AgentCreditDirection;
  amountCents: number;
};

function validCents(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

export function createAgentCreditOperationId(): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error('SECURE_OPERATION_UNAVAILABLE');
  }

  return globalThis.crypto.randomUUID();
}

export function parseAgentCreditAmount(value: string): number | null {
  const normalized = value.trim();

  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    return null;
  }

  const [whole, fractional = ''] = normalized.split('.');
  const cents =
    Number(whole) * 100 +
    Number(fractional.padEnd(2, '0'));

  return validCents(cents) && cents > 0 ? cents : null;
}

export async function getCommercialAgentWalletBalances(
  accountId: string,
  agentIds: string[],
): Promise<CommercialAgentWalletBalance[]> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  if (agentIds.length === 0) return [];

  if (
    agentIds.length > 25 ||
    new Set(agentIds).size !== agentIds.length
  ) {
    throw new Error('INVALID_AGENT_WALLET_REQUEST');
  }

  const { data, error } = await supabase.rpc(
    'commercial_get_agent_wallet_balances',
    {
      p_account_id: accountId,
      p_agent_ids: agentIds,
    },
  );

  if (error || !Array.isArray(data)) {
    throw new Error('AGENT_WALLET_BALANCES_UNAVAILABLE');
  }

  const returnedIds = new Set<string>();

  for (const row of data) {
    if (
      !row ||
      !agentIds.includes(row.agent_id) ||
      returnedIds.has(row.agent_id) ||
      row.currency !== 'USD' ||
      !validCents(row.available_cents) ||
      !validCents(row.reserved_cents) ||
      !validCents(row.deficit_cents)
    ) {
      throw new Error('INVALID_AGENT_WALLET_RESPONSE');
    }

    returnedIds.add(row.agent_id);
  }

  if (returnedIds.size !== agentIds.length) {
    throw new Error('INCOMPLETE_AGENT_WALLET_RESPONSE');
  }

  return data as CommercialAgentWalletBalance[];
}

export async function transferCommercialAgentCredit(
  transfer: AgentCreditTransfer,
): Promise<string> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  if (
    !validCents(transfer.amountCents) ||
    transfer.amountCents <= 0 ||
    !['allocate', 'reclaim'].includes(transfer.direction)
  ) {
    throw new Error('INVALID_AGENT_CREDIT_TRANSFER');
  }

  const { data, error } = await supabase.rpc(
    'commercial_transfer_agent_credit',
    {
      p_account_id: transfer.accountId,
      p_agent_id: transfer.agentId,
      p_operation_id: transfer.operationId,
      p_direction: transfer.direction,
      p_amount_cents: transfer.amountCents,
    },
  );

  if (error) {
    const knownErrors = [
      'INSUFFICIENT_AVAILABLE_CREDIT',
      'OUTSTANDING_WALLET_DEFICIT',
      'COMMERCIAL_ACCESS_DENIED',
      'COMMERCIAL_AGENT_UNAVAILABLE',
      'FINANCIAL_IDEMPOTENCY_CONFLICT',
    ];

    const known = knownErrors.find(
      code => error.message === code
    );

    throw new Error(known ?? 'AGENT_CREDIT_TRANSFER_UNCONFIRMED');
  }

  if (data !== transfer.operationId) {
    throw new Error('AGENT_CREDIT_TRANSFER_UNCONFIRMED');
  }

  return data;
}
