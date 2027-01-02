import test from 'node:test';
import assert from 'node:assert/strict';

import {
  recoverRangedExecution as recover,
} from '../supabase/functions/_shared/commercialRangedRecovery.ts';

const now = () => Date.parse('2027-01-02T12:00:00Z');

const context = {
  authorization_id: '11111111-1111-4111-8111-111111111111',
  status: 'authorization_unknown',
  supplier_environment: 'production',
  supplier_external_reference:
    '22222222-2222-4222-8222-222222222222',
  supplier_transaction_id: null,
  supplier_product_id: '42439',
  recipient_phone: '+50900000000',
  source_amount_cents: 2500,
  transaction_id: null,
  transaction_status: null,
};

const confirmation = {
  ...context,
  status: 'confirmation_claimed',
  supplier_transaction_id: '123456789',
  transaction_id: '33333333-3333-4333-8333-333333333333',
  transaction_status: 'processing',
};

function money(amount, unit) {
  return { amount, unit, unit_type: 'CURRENCY' };
}

function fixture(label = 'CREATED') {
  return {
    id: 123456789,
    external_id: context.supplier_external_reference,
    product: {
      id: 42439,
      type: 'RANGED_VALUE_RECHARGE',
    },
    credit_party_identifier: {
      mobile_number: context.recipient_phone,
    },
    status: {
      class: { id: 1, message: label },
      message: label,
    },
    confirmation_date: null,
    confirmation_expiration_date: '2027-01-02T12:30:00Z',
    requested_values: {
      source: money(25, 'USD'),
    },
    adjusted_values: {
      source: money(25, 'USD'),
      destination: money(3500, 'HTG'),
    },
    prices: {
      wholesale: { ...money(25, 'USD'), fee: 0 },
    },
  };
}

function mock(rows = [fixture()]) {
  const calls = [];

  return {
    calls,
    dependencies: {
      async lookup(reference) {
        calls.push(['lookup', reference]);

        return {
          httpStatus: 200,
          totalCount: rows.length,
          body: rows,
        };
      },

      async recordQuote(quote) {
        calls.push(['quote', quote]);
      },

      async markUnknown(id) {
        calls.push(['unknown', id]);
      },

      async recordCancelled(id) {
        calls.push(['cancelled', id]);
      },

      async settle(...args) {
        calls.push(['settle', ...args]);
      },
    },
  };
}

test('Interrupted authorization recovers original supplier quote', async () => {
  const m = mock();
  const result = await recover(context, m.dependencies, now);

  assert.equal(result.status, 'authorized');

  assert.deepEqual(m.calls.map(c => c[0]), [
    'lookup', 'quote',
  ]);

  assert.equal(m.calls[1][1].recipientHtg, 3500);
});

test('Expired quote retains verified supplier ID for cancellation', async () => {
  const row = fixture();
  row.confirmation_expiration_date = '2027-01-02T11:00:00Z';

  const m = mock([row]);
  const result = await recover(context, m.dependencies, now);

  assert.equal(result.status, 'authorization_unknown');

  assert.deepEqual(m.calls[1], [
    'unknown', '123456789',
  ]);
});

test('Recovered cancellation closes original authorization', async () => {
  const m = mock([fixture('CANCELLED')]);
  const result = await recover(context, m.dependencies, now);

  assert.equal(result.status, 'cancelled');

  assert.deepEqual(m.calls[1], [
    'cancelled', '123456789',
  ]);
});

test('Wrong recipient prevents recovery of unknown supplier ID', async () => {
  const row = fixture();
  row.credit_party_identifier.mobile_number = '+50900000001';

  const m = mock([row]);
  const result = await recover(context, m.dependencies, now);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 1);
});

test('Missing supplier transaction remains unresolved', async () => {
  const m = mock([]);
  const result = await recover(context, m.dependencies, now);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 1);
});

test('Duplicate supplier records remain unresolved', async () => {
  const m = mock([fixture(), fixture()]);
  const result = await recover(context, m.dependencies, now);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 1);
});

test('Unexpected delivery before wallet reservation is not settled', async () => {
  const m = mock([fixture('COMPLETED')]);
  const result = await recover(context, m.dependencies, now);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 1);
});

test('Interrupted confirmation captures verified delivery', async () => {
  const m = mock([fixture('COMPLETED')]);
  const result = await recover(confirmation, m.dependencies, now);

  assert.equal(result.transaction_status, 'completed');
  assert.equal(m.calls[1][0], 'settle');
  assert.equal(m.calls[1].at(-1), 'completed');
});

test('Definitive confirmation rejection releases credit', async () => {
  const m = mock([fixture('REJECTED')]);
  const result = await recover(confirmation, m.dependencies, now);

  assert.equal(result.transaction_status, 'failed');
  assert.equal(m.calls[1].at(-1), 'failed');
});

test('Wrong confirmation supplier ID prevents settlement', async () => {
  const row = fixture('COMPLETED');
  row.id = 999999999;

  const m = mock([row]);
  const result = await recover(confirmation, m.dependencies, now);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 1);
});

test('Pending confirmation keeps wallet credit reserved', async () => {
  const m = mock([fixture('CONFIRMED')]);
  const result = await recover(confirmation, m.dependencies, now);

  assert.equal(result.reconciliation_required, true);
  assert.equal(m.calls.length, 1);
});

test('Terminal transaction replay makes no supplier lookup', async () => {
  const m = mock();

  const result = await recover({
    ...confirmation,
    transaction_status: 'completed',
  }, m.dependencies, now);

  assert.equal(result.reconciliation_required, false);
  assert.equal(m.calls.length, 0);
});
