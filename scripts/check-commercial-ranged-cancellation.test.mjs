import test from 'node:test';
import assert from 'node:assert/strict';

import {
  executeRangedCancellation as execute,
} from '../supabase/functions/_shared/commercialRangedCancellation.ts';

const prepared = {
  authorization_id: '11111111-1111-4111-8111-111111111111',
  status: 'cancelling',
  cancellation_claimed: true,
  supplier_environment: 'production',
  supplier_external_reference:
    '22222222-2222-4222-8222-222222222222',
  supplier_transaction_id: '123456789',
};

function lookup(label = 'CANCELLED', overrides = {}) {
  return {
    httpStatus: 200,
    totalCount: 1,
    body: [{
      id: 123456789,
      external_id: prepared.supplier_external_reference,
      status: {
        class: { message: label },
        message: label,
      },
      ...overrides,
    }],
  };
}

function mock(options = {}) {
  const calls = [];

  return {
    calls,
    dependencies: {
      async cancel(id) {
        calls.push(['cancel', id]);

        if (options.timeout) {
          throw new Error('SIMULATED_TIMEOUT');
        }
      },

      async lookup(reference) {
        calls.push(['lookup', reference]);
        return options.lookup ?? lookup();
      },

      async recordCancelled(input) {
        calls.push(['record', input.authorization_id]);

        if (options.recordError) {
          throw new Error('SIMULATED_DATABASE_FAILURE');
        }
      },

      async markUnknown(input) {
        calls.push(['unknown', input.authorization_id]);
      },
    },
  };
}

test('Verified supplier cancellation closes authorization', async () => {
  const m = mock();
  const result = await execute(prepared, m.dependencies);

  assert.equal(result.status, 'cancelled');
  assert.equal(result.reconciliation_required, false);

  assert.deepEqual(m.calls.map(c => c[0]), [
    'cancel', 'lookup', 'record',
  ]);
});

test('Cancellation timeout reconciles verified supplier cancellation', async () => {
  const m = mock({ timeout: true });
  const result = await execute(prepared, m.dependencies);

  assert.equal(result.status, 'cancelled');
  assert.equal(
    m.calls.filter(c => c[0] === 'cancel').length,
    1,
  );
});

test('Duplicate cancellation performs lookup only', async () => {
  const m = mock();

  const result = await execute({
    ...prepared,
    cancellation_claimed: false,
    status: 'cancellation_unknown',
  }, m.dependencies);

  assert.equal(result.status, 'cancelled');

  assert.deepEqual(m.calls.map(c => c[0]), [
    'lookup', 'record',
  ]);
});

test('Already cancelled authorization makes no supplier request', async () => {
  const m = mock();

  const result = await execute({
    ...prepared,
    cancellation_claimed: false,
    status: 'cancelled',
  }, m.dependencies);

  assert.equal(result.status, 'cancelled');
  assert.equal(m.calls.length, 0);
});

test('Supplier rejection alone does not prove cancellation', async () => {
  const m = mock({ lookup: lookup('REJECTED') });
  const result = await execute(prepared, m.dependencies);

  assert.equal(result.status, 'cancellation_unknown');

  assert.deepEqual(m.calls.map(c => c[0]), [
    'cancel', 'lookup', 'unknown',
  ]);
});

test('Supplier still processing remains unresolved', async () => {
  const m = mock({ lookup: lookup('CREATED') });
  const result = await execute(prepared, m.dependencies);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls[2][0], 'unknown');
});

test('Wrong transaction ID prevents cancellation completion', async () => {
  const m = mock({
    lookup: lookup('CANCELLED', { id: 999999999 }),
  });

  const result = await execute(prepared, m.dependencies);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls[2][0], 'unknown');
});

test('Wrong external reference prevents cancellation completion', async () => {
  const m = mock({
    lookup: lookup('CANCELLED', {
      external_id: 'wrong-reference',
    }),
  });

  const result = await execute(prepared, m.dependencies);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls[2][0], 'unknown');
});

test('Missing supplier transaction remains unresolved', async () => {
  const m = mock({
    lookup: {
      httpStatus: 200,
      totalCount: 0,
      body: [],
    },
  });

  const result = await execute(prepared, m.dependencies);

  assert.equal(result.status, 'cancellation_unknown');
  assert.equal(m.calls[2][0], 'unknown');
});

test('Database failure does not resend cancellation', async () => {
  const m = mock({ recordError: true });
  const result = await execute(prepared, m.dependencies);

  assert.equal(result.reconciliation_required, true);
  assert.equal(
    m.calls.filter(c => c[0] === 'cancel').length,
    1,
  );
});

test('Confirmation-claimed authorization cannot be cancelled', async () => {
  const m = mock();

  await assert.rejects(
    () => execute({
      ...prepared,
      status: 'confirmation_claimed',
    }, m.dependencies),
    /INVALID_RANGED_CANCELLATION_STATE/,
  );

  assert.equal(m.calls.length, 0);
});
