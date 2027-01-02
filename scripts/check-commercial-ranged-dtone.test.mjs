import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildRangedAuthorizationPayload as build,
  createCommercialRangedDtoneClient as create,
} from '../supabase/functions/_shared/commercialRangedDtone.ts';

const config = {
  ok: true,
  baseUrl: 'https://dvs-api.dtone.com/v1',
  username: 'mock-user',
  password: 'mock-password',
  transactionsPath: '/sync/transactions',
  transactionLookupPath: '/transactions',
};

const request = {
  supplierProductId: '42439',
  externalId: 'ra04-test-001',
  recipientPhone: '+50900000000',
  sourceAmountCents: 2500,
  sourceMinUsd: 0.583587014435823,
  sourceMaxUsd: 51.32753259495792,
};

function mockClient(
  environment = 'production',
  options = config,
) {
  const calls = [];

  const transport = async (url, init) => {
    calls.push({ url, ...init });

    return new Response(
      JSON.stringify({ id: 123456 }),
      { status: 201 }
    );
  };

  return {
    calls,
    client: create(options, environment, transport),
  };
}

test('Digicel authorization cannot auto-confirm', async () => {
  const { client, calls } = mockClient();

  await client.authorize(request);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(
    calls[0].url,
    config.baseUrl + '/sync/transactions'
  );

  const payload = JSON.parse(calls[0].body);

  assert.equal(payload.product_id, 42439);
  assert.equal(payload.auto_confirm, false);
  assert.equal(payload.calculation_mode, 'SOURCE_AMOUNT');
  assert.equal(payload.source.amount, 25);
  assert.equal(payload.source.unit, 'USD');
});

test('Natcom authorization supported', () => {
  const payload = build({
    ...request,
    supplierProductId: '11213',
    sourceMinUsd: 0.2128014687473922,
    sourceMaxUsd: 49.653676041058176,
  });

  assert.equal(payload.product_id, 11213);
  assert.equal(payload.auto_confirm, false);
});

test('Production confirmation uses existing transaction ID', async () => {
  const { client, calls } = mockClient();

  await client.confirm('123456');

  assert.equal(
    calls[0].url,
    config.baseUrl + '/sync/transactions/123456/confirm'
  );
  assert.equal(calls[0].body, undefined);
});

test('Cancellation uses existing transaction ID', async () => {
  const { client, calls } = mockClient();

  await client.cancel('123456');

  assert.equal(
    calls[0].url,
    config.baseUrl + '/transactions/123456/cancel'
  );
  assert.equal(calls[0].body, undefined);
});

test('Preproduction remains isolated', async () => {
  const options = {
    ...config,
    baseUrl: 'https://preprod-dvs-api.dtone.com/v1',
    transactionsPath: '/async/transactions',
  };

  const { client, calls } = mockClient(
    'preproduction', options
  );

  await client.authorize(request);
  await client.confirm('123456');
  await client.cancel('123456');

  assert.equal(
    calls[0].url,
    options.baseUrl + '/async/transactions'
  );
  assert.equal(
    calls[1].url,
    options.baseUrl + '/async/transactions/123456/confirm'
  );
  assert.equal(
    calls[2].url,
    options.baseUrl + '/transactions/123456/cancel'
  );
});

test('Wrong supplier environment rejected', () => {
  assert.throws(
    () => mockClient('preproduction', config),
    /COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED/
  );
});

test('Incorrect production path rejected', () => {
  assert.throws(
    () => mockClient('production', {
      ...config,
      transactionsPath: '/async/transactions',
    }),
    /COMMERCIAL_SUPPLIER_PATH_BLOCKED/
  );
});

test('Invalid authorization requests rejected', () => {
  for (const invalid of [
    { sourceAmountCents: 0 },
    { sourceAmountCents: 6000 },
    { sourceAmountCents: 10 },
    { sourceAmountCents: 2500.5 },
    { supplierProductId: '99999' },
    { recipientPhone: '1234' },
    { externalId: 'invalid reference' },
  ]) {
    assert.throws(
      () => build({ ...request, ...invalid }),
      /INVALID_RANGED_AUTHORIZATION_REQUEST/
    );
  }
});

test('Invalid supplier transaction IDs rejected', () => {
  const { client, calls } = mockClient();

  for (const id of ['0', '../other', '-1', 'abc']) {
    assert.throws(
      () => client.confirm(id),
      /INVALID_SUPPLIER_TRANSACTION_ID/
    );
  }

  assert.equal(calls.length, 0);
});

test('Uncertain request is never retried automatically', async () => {
  let attempts = 0;

  const client = create(
    config,
    'production',
    async () => {
      attempts++;
      throw new Error('SIMULATED_NETWORK_FAILURE');
    }
  );

  await assert.rejects(
    () => client.authorize(request),
    /SIMULATED_NETWORK_FAILURE/
  );

  assert.equal(attempts, 1);
});
