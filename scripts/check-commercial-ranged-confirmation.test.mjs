import test from 'node:test';
import assert from 'node:assert/strict';

import {
  executeRangedConfirmation as execute,
} from '../supabase/functions/_shared/commercialRangedConfirmation.ts';

const now = Date.parse('2027-01-02T12:00:00Z');

const sale = {
  transaction_id: '11111111-1111-4111-8111-111111111111',
  status: 'processing',
  confirmation_claimed: true,
  supplier_environment: 'production',
  supplier_transaction_id: '123456789',
  supplier_external_reference:
    '22222222-2222-4222-8222-222222222222',
  expires_at: '2027-01-02T12:30:00Z',
};

function lookup(disposition = 'delivered', overrides = {}) {
  return {
    kind: 'transaction',
    disposition,
    externalId: sale.supplier_external_reference,
    transactionId: sale.supplier_transaction_id,
    statusSummary: disposition,
    ...overrides,
  };
}

function mock(options = {}) {
  const calls = [];

  return {
    calls,
    dependencies: {
      async confirm(id) {
        calls.push(['confirm', id]);

        if (options.confirmError) {
          throw new Error('SIMULATED_TIMEOUT');
        }
      },

      async lookup(reference) {
        calls.push(['lookup', reference]);

        return options.lookup ?? lookup();
      },

      async settle(...args) {
        calls.push(['settle', ...args]);

        if (options.settleError) {
          throw new Error('SIMULATED_SETTLEMENT_FAILURE');
        }
      },
    },
  };
}

test('Confirm existing transaction and capture credit', async () => {
  const m = mock();
  const result = await execute(sale, m.dependencies, now);

  assert.equal(result.status, 'completed');
  assert.equal(result.reconciliation_required, false);

  assert.deepEqual(m.calls, [
    ['confirm', sale.supplier_transaction_id],
    ['lookup', sale.supplier_external_reference],
    [
      'settle',
      sale.transaction_id,
      sale.supplier_external_reference,
      sale.supplier_transaction_id,
      'completed',
    ],
  ]);
});

test('Definitive rejection releases credit', async () => {
  const m = mock({ lookup: lookup('rejected') });
  const result = await execute(sale, m.dependencies, now);

  assert.equal(result.status, 'failed');
  assert.equal(m.calls[2].at(-1), 'failed');
});

test('Duplicate confirmation claim makes no supplier request', async () => {
  const m = mock();

  await execute(
    { ...sale, confirmation_claimed: false },
    m.dependencies,
    now,
  );

  assert.equal(m.calls.length, 0);
});

test('Confirmation timeout can reconcile successful delivery', async () => {
  const m = mock({ confirmError: true });
  const result = await execute(sale, m.dependencies, now);

  assert.equal(result.status, 'completed');

  assert.equal(
    m.calls.filter(call => call[0] === 'confirm').length,
    1,
  );
});

test('Uncertain confirmation keeps credit reserved', async () => {
  const m = mock({
    confirmError: true,
    lookup: lookup('in_progress'),
  });

  const result = await execute(sale, m.dependencies, now);

  assert.equal(result.status, 'processing');
  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 2);
});

test('Wrong supplier transaction ID prevents settlement', async () => {
  const m = mock({
    lookup: lookup('delivered', {
      transactionId: '999999999',
    }),
  });

  const result = await execute(sale, m.dependencies, now);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 2);
});

test('Wrong external reference prevents settlement', async () => {
  const m = mock({
    lookup: lookup('delivered', {
      externalId: 'wrong-reference',
    }),
  });

  const result = await execute(sale, m.dependencies, now);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 2);
});

test('Missing supplier record does not release credit', async () => {
  const m = mock({
    lookup: {
      kind: 'not_accepted',
      reason: 'empty_list',
    },
  });

  const result = await execute(sale, m.dependencies, now);

  assert.equal(result.status, 'processing');
  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 2);
});

test('Expired authorization is not confirmed', async () => {
  const m = mock({ lookup: lookup('in_progress') });

  const result = await execute(
    { ...sale, expires_at: '2027-01-02T11:00:00Z' },
    m.dependencies,
    now,
  );

  assert.equal(result.confirmation_attempted, false);
  assert.equal(result.reconciliation_required, true);

  assert.deepEqual(m.calls, [
    ['lookup', sale.supplier_external_reference],
  ]);
});

test('Expired authorization with definitive rejection releases credit', async () => {
  const m = mock({ lookup: lookup('rejected') });

  const result = await execute(
    { ...sale, expires_at: '2027-01-02T11:00:00Z' },
    m.dependencies,
    now,
  );

  assert.equal(result.status, 'failed');
  assert.equal(result.confirmation_attempted, false);
  assert.equal(m.calls[1].at(-1), 'failed');
});

test('Settlement failure requires reconciliation without retry', async () => {
  const m = mock({ settleError: true });
  const result = await execute(sale, m.dependencies, now);

  assert.equal(result.reconciliation_required, true);
  assert.equal(result.status, 'processing');

  assert.equal(
    m.calls.filter(call => call[0] === 'confirm').length,
    1,
  );
});

test('Invalid prepared transaction makes no supplier request', async () => {
  const m = mock();

  await assert.rejects(
    () => execute(
      { ...sale, supplier_transaction_id: 'invalid' },
      m.dependencies,
      now,
    ),
    /INVALID_PREPARED_RANGED_CONFIRMATION/,
  );

  assert.equal(m.calls.length, 0);
});
