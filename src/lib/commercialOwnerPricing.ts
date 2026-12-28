import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';

export type OwnerPricingRule = {
  id: string;
  supplier_product_id: string | null;
  pricing_method:
    | 'percentage_markup'
    | 'fixed_markup'
    | 'fixed_price';
  pricing_value: number;
};

export type OwnerPricingProduct = {
  product_id: string;
  carrier: 'Digicel' | 'Natcom';
  product_type: 'airtime' | 'data';
  product_name: string;
  purchase_price_usd: number | null;
  selling_price_usd: number | null;
  gross_profit_usd: number | null;
};

export type OwnerPricing = {
  account_id: string;
  supplier_environment: 'preproduction' | 'production';
  currency: 'USD';
  rules: OwnerPricingRule[];
  products: OwnerPricingProduct[];
};

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validMoney(value: unknown): boolean {
  return value === null ||
    (typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= 0);
}

function validatePricing(
  value: unknown,
  accountId: string
): value is OwnerPricing {
  if (!value || typeof value !== 'object') return false;

  const p = value as OwnerPricing;

  return (
    p.account_id === accountId &&
    p.currency === 'USD' &&
    (
      p.supplier_environment === 'preproduction' ||
      p.supplier_environment === 'production'
    ) &&
    Array.isArray(p.rules) &&
    Array.isArray(p.products) &&
    p.rules.every(r =>
      r &&
      UUID.test(r.id) &&
      (
        r.supplier_product_id === null ||
        UUID.test(r.supplier_product_id)
      ) &&
      [
        'percentage_markup',
        'fixed_markup',
        'fixed_price'
      ].includes(r.pricing_method) &&
      typeof r.pricing_value === 'number' &&
      Number.isFinite(r.pricing_value) &&
      r.pricing_value >= 0
    ) &&
    p.products.every(r =>
      r &&
      UUID.test(r.product_id) &&
      ['Digicel', 'Natcom'].includes(r.carrier) &&
      ['airtime', 'data'].includes(r.product_type) &&
      typeof r.product_name === 'string' &&
      validMoney(r.purchase_price_usd) &&
      validMoney(r.selling_price_usd) &&
      validMoney(r.gross_profit_usd)
    )
  );
}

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

export function parseOwnerMarkup(input: string): number {
  const normalized = input.trim().replace(',', '.');

  if (!/^\d{1,8}(\.\d{1,4})?$/.test(normalized)) {
    throw new Error('INVALID_MARKUP');
  }

  const value = Number(normalized);

  if (
    !Number.isFinite(value) ||
    value < 0 ||
    value > 99999999.9999
  ) {
    throw new Error('INVALID_MARKUP');
  }

  return value;
}

export async function getOwnerPricing(
  accountId: string
): Promise<OwnerPricing> {
  const client = await requireClient(accountId);

  const { data, error } = await client.rpc(
    'commercial_get_owner_pricing',
    { p_account_id: accountId }
  );

  if (error) {
    throw new Error('OWNER_PRICING_UNAVAILABLE');
  }

  if (!validatePricing(data, accountId)) {
    throw new Error('INVALID_OWNER_PRICING');
  }

  return data;
}

export async function setOwnerMarkup(
  accountId: string,
  productId: string | null,
  markup: number
): Promise<void> {
  const client = await requireClient(accountId);

  if (productId !== null && !UUID.test(productId)) {
    throw new Error('INVALID_SUPPLIER_PRODUCT');
  }

  parseOwnerMarkup(String(markup));

  const { error } = await client.rpc(
    'commercial_set_owner_markup',
    {
      p_account_id: accountId,
      p_product_id: productId,
      p_markup: markup
    }
  );

  if (error) {
    throw new Error('OWNER_PRICING_UPDATE_FAILED');
  }
}

export async function removeOwnerOverride(
  accountId: string,
  productId: string
): Promise<void> {
  const client = await requireClient(accountId);

  if (!UUID.test(productId)) {
    throw new Error('INVALID_SUPPLIER_PRODUCT');
  }

  const { error } = await client.rpc(
    'commercial_remove_owner_override',
    {
      p_account_id: accountId,
      p_product_id: productId
    }
  );

  if (error) {
    if (error.message === 'DEFAULT_PRICING_REQUIRED') {
      throw new Error('DEFAULT_PRICING_REQUIRED');
    }

    throw new Error('OWNER_OVERRIDE_REMOVAL_FAILED');
  }
}

export async function getAgentProfitVisibility(
  accountId: string
): Promise<boolean> {
  const client = await requireClient(accountId);

  const { data, error } = await client.rpc(
    'commercial_get_agent_profit_visibility',
    { p_account_id: accountId }
  );

  if (error) {
    throw new Error('AGENT_VISIBILITY_UNAVAILABLE');
  }

  if (
    !data ||
    data.account_id !== accountId ||
    typeof data.show_operator_profit_to_agents !== 'boolean'
  ) {
    throw new Error('INVALID_AGENT_VISIBILITY');
  }

  return data.show_operator_profit_to_agents;
}

export async function setAgentProfitVisibility(
  accountId: string,
  visible: boolean
): Promise<boolean> {
  const client = await requireClient(accountId);

  if (typeof visible !== 'boolean') {
    throw new Error('INVALID_AGENT_VISIBILITY');
  }

  const { data, error } = await client.rpc(
    'commercial_set_agent_profit_visibility',
    {
      p_account_id: accountId,
      p_visible: visible
    }
  );

  if (error) {
    throw new Error('AGENT_VISIBILITY_UPDATE_FAILED');
  }

  if (
    !data ||
    data.account_id !== accountId ||
    data.show_operator_profit_to_agents !== visible ||
    typeof data.changed !== 'boolean'
  ) {
    throw new Error('AGENT_VISIBILITY_UNCONFIRMED');
  }

  return data.show_operator_profit_to_agents;
}

export function parseOwnerFixedPrice(input: string): number {
  const normalized = input.trim().replace(',', '.');

  if (!/^\d{1,8}(\.\d{1,2})?$/.test(normalized)) {
    throw new Error('INVALID_FIXED_PRICE');
  }

  const value = Number(normalized);

  if (
    !Number.isFinite(value) ||
    value <= 0 ||
    value > 99999999.99
  ) {
    throw new Error('INVALID_FIXED_PRICE');
  }

  return value;
}

export async function setOwnerFixedPrice(
  accountId: string,
  productId: string,
  price: number
): Promise<void> {
  const client = await requireClient(accountId);

  if (!UUID.test(productId)) {
    throw new Error('INVALID_SUPPLIER_PRODUCT');
  }

  parseOwnerFixedPrice(String(price));

  const { data, error } = await client.rpc(
    'commercial_set_owner_fixed_price',
    {
      p_account_id: accountId,
      p_product_id: productId,
      p_price: price
    }
  );

  if (error) {
    if (error.message === 'PRICE_BELOW_COST') {
      throw new Error('PRICE_BELOW_COST');
    }

    if (error.message === 'INVALID_FIXED_PRICE') {
      throw new Error('INVALID_FIXED_PRICE');
    }

    throw new Error('OWNER_FIXED_PRICE_UPDATE_FAILED');
  }

  if (
    !data ||
    !UUID.test(data.id) ||
    data.account_id !== accountId ||
    data.supplier_product_id !== productId ||
    data.pricing_scope !== 'customer_sale' ||
    data.pricing_method !== 'fixed_price' ||
    data.pricing_value !== price ||
    data.active !== true
  ) {
    throw new Error('OWNER_FIXED_PRICE_UNCONFIRMED');
  }
}
