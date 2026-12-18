import assert from 'node:assert/strict';

import {
  validateCommercialCatalog,
} from '../src/lib/commercialCatalogValidation.ts';

import type {
  CommercialCatalog,
} from '../src/lib/commercial';

const accountId =
  '10000000-0000-4000-8000-000000000001';

const fixture: CommercialCatalog = {
  account_id: accountId,
  membership_role: 'owner',
  currency: 'USD',
  products: [{
    product_id:
      '20000000-0000-4000-8000-000000000001',
    carrier: 'Digicel',
    product_type: 'airtime',
    product_name: '250 HTG',
    recipient_benefits: [{
      type: 'CREDITS',
      unit: 'HTG',
      unit_type: 'CURRENCY',
      amount: {
        base: 250,
        promotion_bonus: 0,
        total_excluding_tax: 250,
        total_including_tax: 250,
      },
    }],
    purchase_price_usd: 1.95,
    selling_price_usd: 2.15,
    gross_profit_usd: 0.20,
    gross_margin_percent: 9.30,
  }],
};

let passed = 0;

function check(
  name: string,
  mutate: (catalog: any) => void,
  expected = false
) {
  const catalog = structuredClone(fixture);

  mutate(catalog);

  assert.equal(
    validateCommercialCatalog(catalog, accountId),
    expected,
    name
  );

  passed++;
  console.log(`PASS: ${name}`);
}

check('valid authorized catalog accepted', () => {}, true);

check('empty authorized catalog accepted', c => {
  c.products = [];
}, true);

check('incorrect account rejected', c => {
  c.account_id =
    '10000000-0000-4000-8000-000000000002';
});

check('invalid role rejected', c => {
  c.membership_role = 'admin';
});

check('invalid currency rejected', c => {
  c.currency = 'HTG';
});

check('invalid product identifier rejected', c => {
  c.products[0].product_id = 'invalid';
});

check('duplicate product rejected', c => {
  c.products.push(structuredClone(c.products[0]));
});

check('unsupported carrier rejected', c => {
  c.products[0].carrier = 'Unknown';
});

check('unsupported service rejected', c => {
  c.products[0].product_type = 'unknown';
});

check('missing recipient benefits rejected', c => {
  c.products[0].recipient_benefits = [];
});

check('nested confidential object rejected', c => {
  c.products[0].recipient_benefits[0].amount.base = {
    supplier_cost_usd: 1.77,
  };
});

check('unexpected confidential field rejected', c => {
  c.products[0].supplier_cost_usd = 1.77;
});

check('unsupported benefit unit rejected', c => {
  c.products[0].recipient_benefits[0].unit = 'USD';
});

check('negative airtime rejected', c => {
  c.products[0].recipient_benefits[0]
    .amount.total_including_tax = -1;
});

check('unlimited talktime accepted', c => {
  c.products[0].product_type = 'data';

  c.products[0].recipient_benefits = [{
    type: 'TALKTIME',
    unit: 'MINUTES',
    unit_type: 'TIME',
    amount: {
      base: -1,
      promotion_bonus: 0,
      total_excluding_tax: -1,
      total_including_tax: -1,
    },
  }, {
    type: 'DATA',
    unit: 'GB',
    unit_type: 'DATA',
    amount: {
      base: 200,
      promotion_bonus: 0,
      total_excluding_tax: 200,
      total_including_tax: 200,
    },
  }];
}, true);

check('non-finite price rejected', c => {
  c.products[0].selling_price_usd = Infinity;
});

check('fractional cent price rejected', c => {
  c.products[0].selling_price_usd = 2.155;
});

check('below-cost sale rejected', c => {
  c.products[0].selling_price_usd = 1.50;
});

check('incorrect gross profit rejected', c => {
  c.products[0].gross_profit_usd = 0.99;
});

check('incorrect gross margin rejected', c => {
  c.products[0].gross_margin_percent = 50;
});

check('unexpected operator profit rejected for owner', c => {
  c.products[0].operator_gross_profit_usd = 0.10;
});

check('authorized agent profit visibility accepted', c => {
  c.membership_role = 'agent';
  c.products[0].operator_gross_profit_usd = 0.10;
}, true);

check('agent without operator profit accepted', c => {
  c.membership_role = 'agent';
}, true);

console.log(
  `FRONTEND_CATALOG_TESTS: ${passed}/23 PASSED`
);
