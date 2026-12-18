export type CommercialCarrier = 'Digicel' | 'Natcom';

export type MatchableCommercialProduct = {
  product_id: string;
  carrier: CommercialCarrier;
  product_type: 'airtime' | 'data';
  selling_price_usd: number;
};

export type CommercialMatchResult<
  T extends MatchableCommercialProduct
> = {
  status: 'invalid' | 'unavailable' | 'exact' |
    'ambiguous' | 'closest';
  selected: T | null;
  suggestions: T[];
};

export function parseCommercialAmountCents(
  amount: string
): number | null {
  const value = amount.trim();

  if (!/^\d+(\.\d{1,2})?$/.test(value)) {
    return null;
  }

  const [whole, fraction = ''] = value.split('.');

  const cents =
    Number(whole) * 100 +
    Number(fraction.padEnd(2, '0'));

  return Number.isSafeInteger(cents) && cents > 0
    ? cents
    : null;
}

function productPriceCents(
  price: number
): number | null {
  if (!Number.isFinite(price) || price <= 0) {
    return null;
  }

  const scaled = price * 100;
  const cents = Math.round(scaled);

  if (
    !Number.isSafeInteger(cents) ||
    Math.abs(scaled - cents) > 0.000001
  ) {
    return null;
  }

  return cents > 0 ? cents : null;
}

export function matchCommercialProducts<
  T extends MatchableCommercialProduct
>(
  products: readonly T[],
  carrier: CommercialCarrier,
  amount: string,
  productType: 'airtime' | 'data' = 'airtime'
): CommercialMatchResult<T> {
  const target = parseCommercialAmountCents(amount);

  if (target === null) {
    return {
      status: 'invalid',
      selected: null,
      suggestions: [],
    };
  }

  const eligible = products.flatMap(product => {
    if (
      product.carrier !== carrier ||
      product.product_type !== productType
    ) {
      return [];
    }

    const cents = productPriceCents(
      product.selling_price_usd
    );

    return cents === null
      ? []
      : [{ product, cents }];
  });

  if (!eligible.length) {
    return {
      status: 'unavailable',
      selected: null,
      suggestions: [],
    };
  }

  eligible.sort((a, b) =>
    Math.abs(a.cents - target) -
      Math.abs(b.cents - target) ||
    a.cents - b.cents ||
    a.product.product_id.localeCompare(
      b.product.product_id
    )
  );

  const exact = eligible.filter(
    item => item.cents === target
  );

  if (exact.length === 1) {
    return {
      status: 'exact',
      selected: exact[0].product,
      suggestions: [],
    };
  }

  if (exact.length > 1) {
    return {
      status: 'ambiguous',
      selected: null,
      suggestions: exact.map(item => item.product),
    };
  }

  return {
    status: 'closest',
    selected: null,
    suggestions: eligible.map(item => item.product),
  };
}
