import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parseCommercialRangedQuote as parse
} from '../supabase/functions/_shared/commercialRangedPricing.ts';

const now = Date.parse('2027-01-02T12:00:00Z');

const expected = {
  supplierProductId: '42439',
  externalId: 'test-quote-001',
  recipientPhone: '+50900000000',
  requestedSourceUsd: 25,
};

const currency = (amount, unit) => ({
  amount,
  unit,
  unit_type: 'CURRENCY',
});

function fixture(productId = 42439) {
  return {
    id: 123456,
    external_id: expected.externalId,
    product: {
      id: productId,
      type: 'RANGED_VALUE_RECHARGE',
    },
    status: {
      class: { id: 1 },
      message: 'CREATED',
    },
    confirmation_date: null,
    confirmation_expiration_date: '2027-01-02T13:00:00Z',
    credit_party_identifier: {
      mobile_number: expected.recipientPhone,
    },
    requested_values: {
      source: currency(25, 'USD'),
    },
    adjusted_values: {
      source: currency(25, 'USD'),
      destination: currency(3500, 'HTG'),
    },
    prices: {
      wholesale: {
        ...currency(25, 'USD'),
        fee: 0,
      },
    },
  };
}

test('Digicel ranged quote', () => {
  const result = parse(fixture(), expected, now);
  assert.equal(result.supplierCostCents, 2500);
  assert.equal(result.recipientHtg, 3500);
  assert.equal(result.totalSupplierCostCents, 2500);
});

test('Natcom ranged quote', () => {
  const result = parse(fixture(11213), {
    ...expected,
    supplierProductId: '11213',
  }, now);

  assert.equal(result.recipientHtg, 3500);
});

test('Supplier fee included', () => {
  const response = fixture();
  response.prices.wholesale.fee = 0.15;

  assert.equal(
    parse(response, expected, now).totalSupplierCostCents,
    2515
  );
});

test('Expired quote rejected', () => {
  assert.throws(
    () => parse(fixture(), expected, now + 3600000),
    /RANGED_QUOTE_EXPIRED/
  );
});

test('Wrong product rejected', () => {
  assert.throws(
    () => parse(fixture(11213), expected, now),
    /RANGED_QUOTE_IDENTITY_MISMATCH/
  );
});

test('Confirmed transaction rejected', () => {
  const response = fixture();
  response.status.message = 'CONFIRMED';

  assert.throws(
    () => parse(response, expected, now),
    /RANGED_QUOTE_NOT_UNCONFIRMED/
  );
});

test('Incorrect source amount rejected', () => {
  const response = fixture();
  response.requested_values.source.amount = 30;

  assert.throws(
    () => parse(response, expected, now),
    /RANGED_SOURCE_AMOUNT_MISMATCH/
  );
});

test('Incorrect recipient currency rejected', () => {
  const response = fixture();
  response.adjusted_values.destination.unit = 'USD';

  assert.throws(
    () => parse(response, expected, now),
    /INVALID_RANGED_CURRENCY/
  );
});

test('Fractional-cent cost rejected', () => {
  const response = fixture();
  response.prices.wholesale.amount = 25.12345;

  assert.throws(
    () => parse(response, expected, now),
    /UNSUPPORTED_SUPPLIER_PRICE_PRECISION/
  );
});

test('Incorrect recipient rejected', () => {
  const response = fixture();
  response.credit_party_identifier.mobile_number = '+50900000001';

  assert.throws(
    () => parse(response, expected, now),
    /RANGED_QUOTE_IDENTITY_MISMATCH/
  );
});
