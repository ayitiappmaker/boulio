import { supabase } from '@/lib/supabase';

export type CommercialWalletBalance = {
  account_id: string;
  membership_role: 'owner' | 'agent';
  currency: 'USD';
  available_cents: number;
  reserved_cents: number;
  deficit_cents: number;
  spending_restricted: boolean;
  can_fund: boolean;
};

export type CommercialFundingPayment = {
  code:
    | 'FUNDING_PAYMENT_READY'
    | 'FUNDING_PAYMENT_PROCESSING'
    | 'FUNDING_ALREADY_CREDITED';
  payment_intent_id?: string;
  client_secret?: string;
  credit_cents?: number;
  fee_cents?: number;
  total_cents?: number;
  currency?: 'USD';
};

function validCents(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

export function parseFundingAmount(value: string): number | null {
  const normalized = value.trim();

  if (!/^\d{1,3}(\.\d{1,2})?$/.test(normalized)) {
    return null;
  }

  const [whole, fractional = ''] = normalized.split('.');

  const cents =
    Number(whole) * 100 +
    Number(fractional.padEnd(2, '0'));

  return cents >= 2500 && cents <= 50000
    ? cents
    : null;
}

export function formatCommercialCredit(cents: number): string {
  return (cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });
}

export async function getCommercialWalletBalance(
  accountId: string
): Promise<CommercialWalletBalance> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_get_wallet_balance',
    { p_account_id: accountId }
  );

  if (error || !data) {
    throw new Error('WALLET_BALANCE_UNAVAILABLE');
  }

  if (
    data.account_id !== accountId ||
    !['owner', 'agent'].includes(data.membership_role) ||
    data.currency !== 'USD' ||
    !validCents(data.available_cents) ||
    !validCents(data.reserved_cents) ||
    !validCents(data.deficit_cents) ||
    typeof data.spending_restricted !== 'boolean' ||
    typeof data.can_fund !== 'boolean' ||
    (data.membership_role === 'agent' && data.can_fund)
  ) {
    throw new Error('INVALID_WALLET_RESPONSE');
  }

  return data as CommercialWalletBalance;
}

export async function createCommercialFunding(
  accountId: string,
  requestId: string,
  creditCents: number
): Promise<string> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  if (
    !validCents(creditCents) ||
    creditCents < 2500 ||
    creditCents > 50000
  ) {
    throw new Error('FUNDING_AMOUNT_OUT_OF_RANGE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_create_funding',
    {
      p_account_id: accountId,
      p_request_id: requestId,
      p_credit_cents: creditCents,
    }
  );

  if (
    error ||
    typeof data !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data)
  ) {
    throw new Error('FUNDING_REQUEST_UNAVAILABLE');
  }

  return data;
}

export async function prepareCommercialFunding(
  fundingId: string,
  expectedCreditCents: number
): Promise<CommercialFundingPayment> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  const { data, error } = await supabase.functions.invoke(
    'create-payment',
    {
      body: {
        target_type: 'commercial_funding',
        target_id: fundingId,
      },
    }
  );

  if (error || !data || data.ok !== true) {
    throw new Error('FUNDING_PAYMENT_UNAVAILABLE');
  }

  if (data.code === 'FUNDING_ALREADY_CREDITED') {
    return { code: data.code };
  }

  if (
    typeof data.payment_intent_id !== 'string' ||
    !/^pi_[A-Za-z0-9]+$/.test(data.payment_intent_id)
  ) {
    throw new Error('INVALID_PAYMENT_RESPONSE');
  }

  if (data.code === 'FUNDING_PAYMENT_PROCESSING') {
    return {
      code: data.code,
      payment_intent_id: data.payment_intent_id,
    };
  }

  if (
    data.code !== 'FUNDING_PAYMENT_READY' ||
    data.currency !== 'USD' ||
    data.credit_cents !== expectedCreditCents ||
    data.fee_cents !== 0 ||
    data.total_cents !== expectedCreditCents ||
    typeof data.client_secret !== 'string' ||
    !data.client_secret.startsWith(
      `${data.payment_intent_id}_secret_`
    )
  ) {
    throw new Error('INVALID_PAYMENT_RESPONSE');
  }

  return {
    code: data.code,
    payment_intent_id: data.payment_intent_id,
    client_secret: data.client_secret,
    credit_cents: data.credit_cents,
    fee_cents: data.fee_cents,
    total_cents: data.total_cents,
    currency: 'USD',
  };
}

export type CommercialFundingStatus = {
  funding_id: string;
  account_id: string;
  status: 'pending' | 'credited' | 'canceled';
  currency: 'USD';
  credit_cents: number;
  fee_cents: number;
  total_cents: number;
  payment_bound: boolean;
  credited_at: string | null;
};

export async function getCommercialFundingStatus(
  accountId: string,
  fundingId: string
): Promise<CommercialFundingStatus> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_get_funding_status',
    {
      p_account_id: accountId,
      p_funding_id: fundingId,
    }
  );

  if (error || !data) {
    throw new Error('FUNDING_STATUS_UNAVAILABLE');
  }

  if (
    data.funding_id !== fundingId ||
    data.account_id !== accountId ||
    !['pending', 'credited', 'canceled'].includes(data.status) ||
    data.currency !== 'USD' ||
    !validCents(data.credit_cents) ||
    data.credit_cents < 2500 ||
    data.credit_cents > 50000 ||
    data.fee_cents !== 0 ||
    data.total_cents !== data.credit_cents ||
    typeof data.payment_bound !== 'boolean' ||
    (
      data.status === 'credited' &&
      (
        !data.payment_bound ||
        typeof data.credited_at !== 'string' ||
        !Number.isFinite(Date.parse(data.credited_at))
      )
    ) ||
    (
      data.status !== 'credited' &&
      data.credited_at !== null
    )
  ) {
    throw new Error('INVALID_FUNDING_STATUS_RESPONSE');
  }

  return data as CommercialFundingStatus;
}

export async function getCommercialFundingUserId(): Promise<string> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  const { data, error } = await supabase.auth.getUser();

  if (error || !data.user?.id) {
    throw new Error('FUNDING_AUTH_REQUIRED');
  }

  return data.user.id;
}

export type CommercialPendingFunding = CommercialFundingStatus & {
  request_id: string;
  status: 'pending';
};

export async function getCommercialPendingFunding(
  accountId: string
): Promise<CommercialPendingFunding | null> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_get_pending_funding',
    { p_account_id: accountId }
  );

  if (error) {
    throw new Error('PENDING_FUNDING_UNAVAILABLE');
  }

  if (data === null) return null;

  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    !data ||
    data.account_id !== accountId ||
    typeof data.funding_id !== 'string' ||
    !uuid.test(data.funding_id) ||
    typeof data.request_id !== 'string' ||
    !uuid.test(data.request_id) ||
    data.status !== 'pending' ||
    data.currency !== 'USD' ||
    !validCents(data.credit_cents) ||
    data.credit_cents < 2500 ||
    data.credit_cents > 50000 ||
    data.fee_cents !== 0 ||
    data.total_cents !== data.credit_cents ||
    typeof data.payment_bound !== 'boolean' ||
    data.credited_at !== null
  ) {
    throw new Error('INVALID_PENDING_FUNDING_RESPONSE');
  }

  return data as CommercialPendingFunding;
}
