import { supabase } from '@/lib/supabase';

export const COMMERCIAL_FX_CURRENCIES = [
  'HTG', 'DOP', 'BRL', 'CLP', 'CAD',
] as const;

export type CommercialFxCurrency =
  typeof COMMERCIAL_FX_CURRENCIES[number];

export type CommercialExchangeRate = {
  currency: CommercialFxCurrency;
  rate: number | null;
  rate_id: string | null;
  effective_date: string | null;
  updated_at: string | null;
};

export type CommercialEffectiveExchangeRate = {
  agent_id: string;
  base_currency: 'USD';
  currency: CommercialFxCurrency | 'USD';
  rate: number | null;
  source:
    | 'identity'
    | 'agent_override'
    | 'operator_default'
    | 'unavailable';
  rate_id: string | null;
  effective_date: string | null;
};

function isFxCurrency(
  value: unknown,
): value is CommercialFxCurrency {
  return COMMERCIAL_FX_CURRENCIES.some(
    currency => currency === value,
  );
}

function isValidRate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value < 1e12
  );
}

export function parseCommercialExchangeRate(
  value: string,
): number | null {
  const normalized = value.trim();

  if (!/^\d+(\.\d{1,6})?$/.test(normalized)) {
    return null;
  }

  const rate = Number(normalized);

  return isValidRate(rate) ? rate : null;
}

export async function getCommercialExchangeRates(
  accountId: string,
): Promise<CommercialExchangeRate[]> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_list_exchange_rates',
    { p_account_id: accountId },
  );

  if (error) throw error;

  if (
    !Array.isArray(data) ||
    data.length !== COMMERCIAL_FX_CURRENCIES.length ||
    new Set(data.map(row => row?.currency)).size !==
      COMMERCIAL_FX_CURRENCIES.length ||
    data.some(row =>
      !row ||
      !isFxCurrency(row.currency) ||
      (row.rate !== null && !isValidRate(row.rate))
    )
  ) {
    throw new Error('INVALID_EXCHANGE_RATE_RESPONSE');
  }

  return data as CommercialExchangeRate[];
}

export async function setCommercialExchangeRate(
  accountId: string,
  currency: CommercialFxCurrency,
  rate: number,
  effectiveDate: string,
): Promise<string> {
  if (!isFxCurrency(currency) || !isValidRate(rate)) {
    throw new Error('INVALID_EXCHANGE_RATE');
  }

  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_set_exchange_rate',
    {
      p_account_id: accountId,
      p_currency: currency,
      p_rate: rate,
      p_effective_date: effectiveDate,
    },
  );

  if (error) throw error;

  if (typeof data !== 'string' || !data) {
    throw new Error('EXCHANGE_RATE_SAVE_UNCONFIRMED');
  }

  return data;
}

export async function setCommercialAgentExchangeRate(
  accountId: string,
  agentId: string,
  rate: number | null,
  effectiveDate: string,
): Promise<string> {
  if (rate !== null && !isValidRate(rate)) {
    throw new Error('INVALID_EXCHANGE_RATE');
  }

  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_set_agent_exchange_rate',
    {
      p_account_id: accountId,
      p_agent_id: agentId,
      p_rate: rate,
      p_effective_date: effectiveDate,
    },
  );

  if (error) throw error;

  if (typeof data !== 'string' || !data) {
    throw new Error('EXCHANGE_RATE_SAVE_UNCONFIRMED');
  }

  return data;
}

export async function getCommercialEffectiveExchangeRate(
  accountId: string,
  agentId: string,
): Promise<CommercialEffectiveExchangeRate> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_get_effective_exchange_rate',
    {
      p_account_id: accountId,
      p_agent_id: agentId,
    },
  );

  if (error) throw error;

  if (
    !data ||
    data.agent_id !== agentId ||
    data.base_currency !== 'USD' ||
    (data.currency !== 'USD' && !isFxCurrency(data.currency)) ||
    ![
      'identity',
      'agent_override',
      'operator_default',
      'unavailable',
    ].includes(data.source) ||
    (data.source === 'unavailable'
      ? data.rate !== null
      : !isValidRate(data.rate)) ||
    (data.currency === 'USD'
      ? data.source !== 'identity' || data.rate !== 1
      : data.source === 'identity')
  ) {
    throw new Error('INVALID_EXCHANGE_RATE_RESPONSE');
  }

  return data as CommercialEffectiveExchangeRate;
}
