import type {
  CommercialCatalog,
  CommercialCatalogProduct,
  CommercialRecipientBenefit,
} from './commercial';

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(value)
  );
}

function isFiniteNumber(
  value: unknown
): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value)
  );
}

function isMoney(value: unknown): value is number {
  if (!isFiniteNumber(value) || value < 0) {
    return false;
  }

  const cents = value * 100;

  return (
    Number.isSafeInteger(Math.round(cents)) &&
    Math.abs(cents - Math.round(cents)) < 0.000001
  );
}

function allowedKeys(
  value: Record<string, unknown>,
  keys: readonly string[]
): boolean {
  return Object.keys(value).every(
    key => keys.includes(key)
  );
}

function isBenefit(
  value: unknown
): value is CommercialRecipientBenefit {
  if (!isRecord(value)) return false;

  if (!allowedKeys(value, [
    'type', 'unit', 'unit_type', 'amount',
    'additional_information',
  ])) return false;

  if (
    'additional_information' in value &&
    value.additional_information !== null &&
    typeof value.additional_information !== 'string'
  ) return false;

  const validCombination =
    (
      value.type === 'CREDITS' &&
      value.unit === 'HTG' &&
      value.unit_type === 'CURRENCY'
    ) ||
    (
      value.type === 'TALKTIME' &&
      value.unit === 'MINUTES' &&
      value.unit_type === 'TIME'
    ) ||
    (
      value.type === 'DATA' &&
      value.unit === 'GB' &&
      value.unit_type === 'DATA'
    );

  if (!validCombination || !isRecord(value.amount)) {
    return false;
  }

  const amountKeys = [
    'base',
    'promotion_bonus',
    'total_excluding_tax',
    'total_including_tax',
  ] as const;

  const amount = value.amount;

  if (!allowedKeys(amount, amountKeys)) {
    return false;
  }

  return amountKeys.every(key => {
    const number = amount[key];

    return (
      isFiniteNumber(number) &&
      (
        number >= 0 ||
        (
          (value.type === 'TALKTIME' ||
            value.type === 'DATA') &&
          number === -1
        )
      )
    );
  });
}

function isProduct(
  value: unknown,
  role: 'owner' | 'agent'
): value is CommercialCatalogProduct {
  if (!isRecord(value)) return false;

  if (!allowedKeys(value, [
    'product_id',
    'carrier',
    'product_type',
    'product_name',
    'recipient_benefits',
    'purchase_price_usd',
    'selling_price_usd',
    'gross_profit_usd',
    'gross_margin_percent',
    'operator_gross_profit_usd',
  ])) return false;

  if (
    !isUuid(value.product_id) ||
    !['Digicel', 'Natcom'].includes(
      String(value.carrier)
    ) ||
    typeof value.carrier !== 'string' ||
    !['airtime', 'data'].includes(
      String(value.product_type)
    ) ||
    typeof value.product_type !== 'string' ||
    typeof value.product_name !== 'string' ||
    !value.product_name.trim()
  ) return false;

  if (
    !Array.isArray(value.recipient_benefits) ||
    value.recipient_benefits.length === 0 ||
    !value.recipient_benefits.every(isBenefit)
  ) return false;

  const purchase = value.purchase_price_usd;
  const selling = value.selling_price_usd;
  const profit = value.gross_profit_usd;
  const margin = value.gross_margin_percent;

  if (!isMoney(selling) || selling <= 0) {
    return false;
  }

  const restrictedPricing =
    purchase === null &&
    profit === null &&
    margin === null;

  if (restrictedPricing) {
    return (
      role === 'agent' &&
      !('operator_gross_profit_usd' in value)
    );
  }

  if (
    !isMoney(purchase) ||
    !isMoney(profit) ||
    !isMoney(margin)
  ) return false;

  if (
    purchase <= 0 ||
    selling <= 0 ||
    selling < purchase ||
    margin > 100
  ) return false;

  const expectedProfit =
    Math.round(selling * 100) -
    Math.round(purchase * 100);

  if (
    Math.round(profit * 100) !== expectedProfit
  ) return false;

  const expectedMargin =
    Math.round(
      expectedProfit /
      Math.round(selling * 100) * 10000
    ) / 100;

  if (
    Math.abs(margin - expectedMargin) > 0.000001
  ) return false;

  if ('operator_gross_profit_usd' in value) {
    if (
      role !== 'agent' ||
      !isMoney(value.operator_gross_profit_usd)
    ) return false;
  }

  return true;
}

export function validateCommercialCatalog(
  value: unknown,
  accountId: string
): value is CommercialCatalog {
  if (!isRecord(value)) return false;

  if (!allowedKeys(value, [
    'account_id',
    'membership_role',
    'currency',
    'products',
  ])) return false;

  if (
    !isUuid(value.account_id) ||
    value.account_id !== accountId ||
    value.currency !== 'USD' ||
    (
      value.membership_role !== 'owner' &&
      value.membership_role !== 'agent'
    ) ||
    !Array.isArray(value.products)
  ) return false;

  const role = value.membership_role;
  const seen = new Set<string>();

  for (const product of value.products) {
    if (!isProduct(product, role)) return false;

    if (seen.has(product.product_id)) return false;

    seen.add(product.product_id);
  }

  return true;
}
