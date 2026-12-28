import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';
import {
  parseOwnerMarkup,
  parseOwnerFixedPrice,
  type OwnerPricingRule,
} from '@/lib/commercialOwnerPricing';

export type AgentWholesaleRule = OwnerPricingRule & {
  agent_id: string | null;
  updated_at: string;
};

export type AgentWholesalePricing = {
  account_id: string;
  supplier_environment: 'preproduction' | 'production';
  currency: 'USD';
  rules: AgentWholesaleRule[];
};

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireClient(accountId: string) {
  if (!UUID.test(accountId)) {
    throw new Error('INVALID_ACCOUNT');
  }

  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  if (!await getCurrentSession()) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  return supabase;
}

function validateTarget(
  agentId: string | null,
  productId: string | null,
) {
  if (agentId !== null && !UUID.test(agentId)) {
    throw new Error('INVALID_AGENT');
  }

  if (productId !== null && !UUID.test(productId)) {
    throw new Error('INVALID_SUPPLIER_PRODUCT');
  }
}

function validRule(r: AgentWholesaleRule): boolean {
  return !!r &&
    UUID.test(r.id) &&
    (r.agent_id === null || UUID.test(r.agent_id)) &&
    (
      r.supplier_product_id === null ||
      UUID.test(r.supplier_product_id)
    ) &&
    [
      'percentage_markup',
      'fixed_markup',
      'fixed_price',
    ].includes(r.pricing_method) &&
    typeof r.pricing_value === 'number' &&
    Number.isFinite(r.pricing_value) &&
    r.pricing_value >= 0 &&
    typeof r.updated_at === 'string';
}

export async function getAgentWholesalePricing(
  accountId: string,
): Promise<AgentWholesalePricing> {
  const client = await requireClient(accountId);

  const { data, error } = await client.rpc(
    'commercial_get_agent_wholesale_pricing',
    { p_account_id: accountId },
  );

  if (error) {
    throw new Error('AGENT_WHOLESALE_UNAVAILABLE');
  }

  if (
    !data ||
    data.account_id !== accountId ||
    data.currency !== 'USD' ||
    !['preproduction', 'production'].includes(
      data.supplier_environment
    ) ||
    !Array.isArray(data.rules) ||
    !data.rules.every(validRule)
  ) {
    throw new Error('INVALID_AGENT_WHOLESALE');
  }

  return data;
}

export async function setAgentWholesalePrice(
  accountId: string,
  agentId: string | null,
  productId: string | null,
  value: number,
): Promise<void> {
  const client = await requireClient(accountId);

  validateTarget(agentId, productId);

  const method = productId === null
    ? 'percentage_markup'
    : 'fixed_price';

  if (productId === null) {
    parseOwnerMarkup(String(value));
  } else {
    parseOwnerFixedPrice(String(value));
  }

  const { data, error } = await client.rpc(
    'commercial_set_agent_wholesale_price',
    {
      p_account_id: accountId,
      p_agent_id: agentId,
      p_product_id: productId,
      p_value: value,
    },
  );

  if (error) {
    if ([
      'PRICE_BELOW_COST',
      'INVALID_FIXED_PRICE',
      'INVALID_PRICING_VALUE',
      'COMMERCIAL_AGENT_UNAVAILABLE',
    ].includes(error.message)) {
      throw new Error(error.message);
    }

    throw new Error('AGENT_WHOLESALE_UPDATE_FAILED');
  }

  if (
    !data ||
    !UUID.test(data.id) ||
    data.account_id !== accountId ||
    data.agent_id !== agentId ||
    data.supplier_product_id !== productId ||
    data.pricing_scope !== 'agent_purchase' ||
    data.pricing_method !== method ||
    data.pricing_value !== value ||
    data.active !== true
  ) {
    throw new Error('AGENT_WHOLESALE_UPDATE_UNCONFIRMED');
  }
}

export async function removeAgentWholesaleOverride(
  accountId: string,
  agentId: string | null,
  productId: string | null,
): Promise<void> {
  const client = await requireClient(accountId);

  validateTarget(agentId, productId);

  if (agentId === null && productId === null) {
    throw new Error('DEFAULT_PRICING_REQUIRED');
  }

  const { data, error } = await client.rpc(
    'commercial_remove_agent_wholesale_override',
    {
      p_account_id: accountId,
      p_agent_id: agentId,
      p_product_id: productId,
    },
  );

  if (error) {
    throw new Error('AGENT_WHOLESALE_REMOVAL_FAILED');
  }

  if (
    !data ||
    data.account_id !== accountId ||
    data.agent_id !== agentId ||
    data.supplier_product_id !== productId ||
    typeof data.removed !== 'boolean' ||
    (data.removed && data.active !== false)
  ) {
    throw new Error('AGENT_WHOLESALE_REMOVAL_UNCONFIRMED');
  }
}

export function resolveAgentWholesaleRule(
  rules: AgentWholesaleRule[],
  agentId: string | null,
  productId: string,
): AgentWholesaleRule | null {
  const find = (
    agent: string | null,
    product: string | null,
  ) => rules.find(rule =>
    rule.agent_id === agent &&
    rule.supplier_product_id === product
  );

  return (
    (agentId !== null
      ? find(agentId, productId) ?? find(agentId, null)
      : undefined) ??
    find(null, productId) ??
    find(null, null) ??
    null
  );
}

export function previewAgentWholesalePrice(
  purchasePrice: number | null,
  rule: AgentWholesaleRule | null,
): number | null {
  if (
    purchasePrice === null ||
    !Number.isFinite(purchasePrice) ||
    purchasePrice <= 0 ||
    !rule
  ) {
    return null;
  }

  let price: number;

  switch (rule.pricing_method) {
    case 'fixed_price':
      price = rule.pricing_value;
      break;

    case 'fixed_markup':
      price = purchasePrice + rule.pricing_value;
      break;

    case 'percentage_markup':
      price = purchasePrice *
        (1 + rule.pricing_value / 100);
      break;

    default:
      return null;
  }

  price = Math.round((price + Number.EPSILON) * 100) / 100;

  return Number.isFinite(price) &&
    price > 0 &&
    price >= purchasePrice
    ? price
    : null;
}
