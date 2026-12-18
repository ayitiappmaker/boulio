import assert from 'node:assert/strict';

import {
  matchCommercialProducts,
  parseCommercialAmountCents,
  type MatchableCommercialProduct,
} from '../src/lib/commercialProductMatching.ts';

const products: MatchableCommercialProduct[] = [
  {
    product_id: 'd1',
    carrier: 'Digicel',
    product_type: 'airtime',
    selling_price_usd: 1.90,
  },
  {
    product_id: 'd2',
    carrier: 'Digicel',
    product_type: 'airtime',
    selling_price_usd: 2.10,
  },
  {
    product_id: 'd3',
    carrier: 'Digicel',
    product_type: 'airtime',
    selling_price_usd: 2.25,
  },
  {
    product_id: 'n1',
    carrier: 'Natcom',
    product_type: 'airtime',
    selling_price_usd: 2.00,
  },
  {
    product_id: 'b1',
    carrier: 'Digicel',
    product_type: 'data',
    selling_price_usd: 2.10,
  },
];

let passed = 0;

function check(name: string, test: () => void) {
  test();
  passed++;
  console.log(`PASS: ${name}`);
}

check('USD amount parsed into integer cents', () => {
  assert.equal(parseCommercialAmountCents('2.10'), 210);
  assert.equal(parseCommercialAmountCents('2'), 200);
  assert.equal(parseCommercialAmountCents('2.1'), 210);
});

check('invalid amounts rejected', () => {
  for (const value of [
    '', '0', '-2', '2.105', 'abc',
    'NaN', 'Infinity', '2e3', '999999999999999999'
  ]) {
    assert.equal(parseCommercialAmountCents(value), null);
  }
});

check('unique exact match automatically selected', () => {
  const result = matchCommercialProducts(
    products, 'Digicel', '2.10'
  );

  assert.equal(result.status, 'exact');
  assert.equal(result.selected?.product_id, 'd2');
});

check('closest matches sorted by price difference', () => {
  const result = matchCommercialProducts(
    products, 'Digicel', '2.20'
  );

  assert.equal(result.status, 'closest');
  assert.equal(result.selected, null);
  assert.deepEqual(
    result.suggestions.map(p => p.product_id),
    ['d3', 'd2', 'd1']
  );
});

check('equal-distance matches show lower price first', () => {
  const result = matchCommercialProducts(
    products, 'Digicel', '2.00'
  );

  assert.deepEqual(
    result.suggestions.map(p => p.product_id),
    ['d1', 'd2', 'd3']
  );
});

check('ambiguous exact matches require selection', () => {
  const result = matchCommercialProducts(
    [
      ...products,
      {
        ...products[1],
        product_id: 'd4',
      },
    ],
    'Digicel',
    '2.10'
  );

  assert.equal(result.status, 'ambiguous');
  assert.equal(result.selected, null);
  assert.equal(result.suggestions.length, 2);
});

check('carrier filtering enforced', () => {
  const result = matchCommercialProducts(
    products, 'Natcom', '2.00'
  );

  assert.equal(result.selected?.product_id, 'n1');
});

check('airtime and bundles matched separately', () => {
  const result = matchCommercialProducts(
    products, 'Digicel', '2.10', 'data'
  );

  assert.equal(result.selected?.product_id, 'b1');
});

check('invalid input produces no suggestions', () => {
  const result = matchCommercialProducts(
    products, 'Digicel', '0'
  );

  assert.equal(result.status, 'invalid');
  assert.equal(result.selected, null);
  assert.equal(result.suggestions.length, 0);
});

check('empty catalog handled safely', () => {
  const result = matchCommercialProducts(
    [], 'Digicel', '2.10'
  );

  assert.equal(result.status, 'unavailable');
});

check('invalid product prices excluded', () => {
  const invalidProducts = [0, -1, NaN, Infinity, 2.105]
    .map((price, index) => ({
      ...products[0],
      product_id: `invalid-${index}`,
      selling_price_usd: price,
    }));

  const result = matchCommercialProducts(
    invalidProducts, 'Digicel', '2.10'
  );

  assert.equal(result.status, 'unavailable');
});

check('original catalog remains unchanged', () => {
  const before = JSON.stringify(products);

  matchCommercialProducts(products, 'Digicel', '2.20');

  assert.equal(JSON.stringify(products), before);
});

console.log(`MATCHING_TESTS: ${passed}/12 PASSED`);
