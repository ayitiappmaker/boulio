import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveWebLoginDestination } from './webLoginDestination.ts';

const account = (accountType, id) => ({
  id,
  account_type: accountType,
  status: 'active',
  membership_role: 'owner',
});

test('consumer-only login stays in the consumer experience', async () => {
  assert.equal(await resolveWebLoginDestination(async () => [], false), '/account');
});

test('active reseller and operator memberships enter the business portal', async () => {
  for (const type of ['retailer', 'operator']) {
    assert.equal(
      await resolveWebLoginDestination(async () => [account(type, 'one')], false),
      '/business',
    );
  }
});

test('multiple business memberships use the existing portal selector', async () => {
  const accounts = [account('retailer', 'one'), account('operator', 'two')];
  assert.equal(await resolveWebLoginDestination(async () => accounts, false), '/business');
});

test('a saved pending registration continues through business login', async () => {
  assert.equal(await resolveWebLoginDestination(async () => [], true), '/business/login');
  assert.equal(await resolveWebLoginDestination(async () => [account('retailer', 'one')], true), '/business/login');
});

test('no active membership, including suspended membership, grants no business route', async () => {
  assert.equal(await resolveWebLoginDestination(async () => [], false), '/account');
});

test('membership lookup failure cannot silently choose consumer', async () => {
  await assert.rejects(
    resolveWebLoginDestination(async () => { throw new Error('network'); }, false),
    /ACCOUNT_LOOKUP_UNAVAILABLE/,
  );
  await assert.rejects(
    resolveWebLoginDestination(async () => null, true),
    /ACCOUNT_LOOKUP_UNAVAILABLE/,
  );
});
