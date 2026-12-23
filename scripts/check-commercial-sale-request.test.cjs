const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(
  path.join(
    __dirname,
    '../supabase/functions/_shared/commercialSaleRequest.ts'
  ),
  'utf8'
);

const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;

const context = { exports: {} };
vm.runInNewContext(compiled, context);

const { validateCommercialSaleRequest: validate } =
  context.exports;

const valid = {
  account_id: 'e5da6f0f-0045-4a87-94b9-bb31466b5831',
  request_id: '11111111-1111-4111-8111-111111111111',
  product_id: '1c5d203c-582f-443e-911f-9255fd16ce36',
  recipient_phone: '+50900000000',
  confirmed_carrier: 'Digicel',
  recipient_confirmed: true,
  expected_purchase_cents: 171,
  expected_selling_cents: 371,
};

test('accepts confirmed numeric purchase price', () => {
  assert.equal(validate(valid).expected_purchase_cents, 171);
});

test('accepts explicit null purchase price', () => {
  assert.equal(validate({
    ...valid,
    expected_purchase_cents: null,
  }).expected_purchase_cents, null);
});

test('rejects missing purchase price', () => {
  const body = { ...valid };
  delete body.expected_purchase_cents;
  assert.throws(() => validate(body), /INVALID_SALE_PRICING/);
});

for (const purchase of [
  0, -1, 1.5, NaN, Infinity, '171', 372,
  Number.MAX_SAFE_INTEGER + 1,
]) {
  test(`rejects invalid purchase price: ${purchase}`, () => {
    assert.throws(() => validate({
      ...valid,
      expected_purchase_cents: purchase,
    }), /INVALID_SALE_PRICING/);
  });
}

for (const selling of [
  undefined, null, 0, -1, 1.5, NaN, Infinity,
  '371', 170, Number.MAX_SAFE_INTEGER + 1,
]) {
  test(`rejects invalid selling price: ${selling}`, () => {
    assert.throws(() => validate({
      ...valid,
      expected_selling_cents: selling,
    }), /INVALID_SALE_PRICING/);
  });
}

test('rejects missing selling price with null purchase', () => {
  const body = {
    ...valid,
    expected_purchase_cents: null,
  };
  delete body.expected_selling_cents;
  assert.throws(() => validate(body), /INVALID_SALE_PRICING/);
});

test('rejects unexpected request fields', () => {
  assert.throws(() => validate({
    ...valid,
    user_id: valid.account_id,
  }), /INVALID_SALE_FIELDS/);
});

test('requires carrier confirmation', () => {
  assert.throws(() => validate({
    ...valid,
    confirmed_carrier: null,
  }), /CARRIER_CONFIRMATION_REQUIRED/);
});

test('requires recipient confirmation', () => {
  assert.throws(() => validate({
    ...valid,
    recipient_confirmed: false,
  }), /RECIPIENT_CONFIRMATION_REQUIRED/);
});

test('rejects invalid recipient phone', () => {
  assert.throws(() => validate({
    ...valid,
    recipient_phone: '12345678',
  }), /INVALID_RECIPIENT_PHONE/);
});

test('rejects invalid account identifier', () => {
  assert.throws(() => validate({
    ...valid,
    account_id: 'invalid',
  }), /INVALID_SALE_IDENTIFIER/);
});
