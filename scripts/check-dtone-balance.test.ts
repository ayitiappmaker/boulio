import { test } from 'node:test';
import assert from 'node:assert/strict';

const env: Record<string, string> = {
  DTONE_API_BASE_URL: 'https://preprod-dvs-api.dtone.com/v1',
  DTONE_API_USERNAME: 'synthetic-user',
  DTONE_API_PASSWORD: 'synthetic-password',
};

Object.assign(globalThis, {
  Deno: {
    env: {
      get: (key: string) => env[key],
    },
  },
});

const { fetchDtoneBalance } = await import(
  '../supabase/functions/_shared/dtoneBalance.ts'
);

const valid = {
  id: 17426,
  unit_type: 'CURRENCY',
  unit: 'USD',
  available: 99971.57,
  holding: 0,
  credit_limit: 0,
};

function mockResponse(payload: unknown, status = 200) {
  globalThis.fetch = async () =>
    new Response(JSON.stringify(payload), { status });
}

test('valid balance and read-only HTTP contract', async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(
      url,
      'https://preprod-dvs-api.dtone.com/v1/balances'
    );
    assert.equal(options?.method, 'GET');
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.body, undefined);
    assert.ok(options?.signal);
    assert.equal(
      new Headers(options?.headers).get('Authorization'),
      'Basic ' + btoa('synthetic-user:synthetic-password')
    );

    return new Response(JSON.stringify([{
      ...valid,
      private_field: 'must not be returned',
    }]));
  };

  const result = await fetchDtoneBalance();

  assert.equal(result.environment, 'preproduction');
  assert.equal(result.balances[0].available, 99971.57);
  assert.equal(result.balances[0].holding, 0);
  assert.equal(result.balances[0].credit_limit, 0);
  assert.ok(Number.isFinite(Date.parse(result.retrieved_at)));
  assert.equal('private_field' in result.balances[0], false);
});

test('single balance object accepted', async () => {
  mockResponse(valid);
  assert.equal((await fetchDtoneBalance()).balances.length, 1);
});

test('multiple currencies remain separate', async () => {
  mockResponse([valid, { ...valid, id: 17427, unit: 'EUR' }]);
  const result = await fetchDtoneBalance();
  assert.equal(result.balances.length, 2);
  assert.equal(result.balances[1].unit, 'EUR');
});

test('legitimate zero balance accepted', async () => {
  mockResponse({ ...valid, available: 0 });
  assert.equal((await fetchDtoneBalance()).balances[0].available, 0);
});

for (const status of [401, 403, 429, 500, 503]) {
  test(`HTTP ${status} fails closed`, async () => {
    mockResponse(valid, status);
    await assert.rejects(
      fetchDtoneBalance(),
      /SUPPLIER_BALANCE_UNAVAILABLE/
    );
  });
}

const invalidCases = [
  ['empty response', []],
  ['null response', null],
  ['missing available balance', { ...valid, available: undefined }],
  ['string amount', { ...valid, available: '100' }],
  ['invalid currency', { ...valid, unit: 'INVALID' }],
  ['invalid balance ID', { ...valid, id: -1 }],
  ['duplicate balance ID', [valid, valid]],
  ['noncurrency balance', { ...valid, unit_type: 'POINTS' }],
  ['missing holding balance', { ...valid, holding: undefined }],
  ['missing credit limit', { ...valid, credit_limit: undefined }],
] as const;

for (const [name, payload] of invalidCases) {
  test(`${name} rejected`, async () => {
    mockResponse(payload);
    await assert.rejects(
      fetchDtoneBalance(),
      /INVALID_SUPPLIER_BALANCE/
    );
  });
}

test('network failure does not produce zero balance', async () => {
  globalThis.fetch = async () => {
    throw new Error('Synthetic network failure');
  };
  await assert.rejects(fetchDtoneBalance());
});

test('unknown supplier URL blocked before HTTP request', async () => {
  const original = env.DTONE_API_BASE_URL;
  env.DTONE_API_BASE_URL = 'https://example.invalid/v1';

  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return new Response(JSON.stringify(valid));
  };

  try {
    await assert.rejects(
      fetchDtoneBalance(),
      /SUPPLIER_ENVIRONMENT_BLOCKED/
    );
    assert.equal(called, false);
  } finally {
    env.DTONE_API_BASE_URL = original;
  }
});

test('production environment identified correctly', async () => {
  const original = env.DTONE_API_BASE_URL;
  env.DTONE_API_BASE_URL = 'https://dvs-api.dtone.com/v1';

  try {
    mockResponse(valid);
    const result = await fetchDtoneBalance();
    assert.equal(result.environment, 'production');
  } finally {
    env.DTONE_API_BASE_URL = original;
  }
});
