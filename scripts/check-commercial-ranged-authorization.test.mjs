import test from 'node:test';
import assert from 'node:assert/strict';

import {
  executeRangedAuthorization as execute,
} from '../supabase/functions/_shared/commercialRangedAuthorization.ts';

const now = () => Date.parse('2027-01-02T12:00:00Z');

const claim = {
  authorization_id: '11111111-1111-4111-8111-111111111111',
  status: 'authorizing',
  authorization_claimed: true,
  supplier_environment: 'production',
  supplier_external_reference:
    '22222222-2222-4222-8222-222222222222',
  supplier_product_id: '42439',
  recipient_phone: '+50900000000',
  source_amount_cents: 2500,
  source_min_usd: 0.59,
  source_max_usd: 51.32,
};

function money(amount, unit) {
  return { amount, unit, unit_type: 'CURRENCY' };
}

function fixture(input = claim) {
  return {
    id: 123456789,
    external_id: input.supplier_external_reference,
    product: {
      id: Number(input.supplier_product_id),
      type: 'RANGED_VALUE_RECHARGE',
    },
    credit_party_identifier: {
      mobile_number: input.recipient_phone,
    },
    status: {
      class: { id: 1 },
      message: 'CREATED',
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
      wholesale: {
        ...money(25, 'USD'),
        fee: 0,
      },
    },
  };
}

function mock(options = {}) {
  const calls = [];

  return {
    calls,
    dependencies: {
      async authorize(request, environment) {
        calls.push(['authorize', request, environment]);

        if (options.timeout) {
          throw new Error('SIMULATED_TIMEOUT');
        }

        return {
          ok: options.ok ?? true,
          httpStatus: options.httpStatus ?? 201,
          body: options.body ?? fixture(),
        };
      },

      async record(input, quote) {
        calls.push(['record', input, quote]);

        if (options.recordError) {
          throw new Error('SIMULATED_DATABASE_FAILURE');
        }

        return {
          id: input.authorization_id,
          status: 'authorized',
        };
      },

      async markUnknown(input, supplierId) {
        calls.push(['unknown', input, supplierId]);

        if (options.recoveryError) {
          throw new Error('SIMULATED_RECOVERY_FAILURE');
        }
      },
    },
  };
}

test('Digicel authorization stores exact supplier quote', async () => {
  const m = mock();
  const result = await execute(claim, m.dependencies, now);

  assert.equal(result.status, 'authorized');
  assert.equal(result.reconciliation_required, false);

  assert.deepEqual(m.calls.map(c => c[0]), [
    'authorize', 'record',
  ]);

  const quote = m.calls[1][2];

  assert.equal(quote.recipientHtg, 3500);
  assert.equal(quote.supplierCostCents, 2500);
  assert.equal(quote.supplierTransactionId, '123456789');
});

test('Natcom authorization supported', async () => {
  const input = {
    ...claim,
    supplier_product_id: '11213',
  };

  const m = mock({ body: fixture(input) });
  const result = await execute(input, m.dependencies, now);

  assert.equal(result.status, 'authorized');
  assert.equal(m.calls[0][1].supplierProductId, '11213');
});

test('Duplicate authorization never reaches supplier', async () => {
  const m = mock();

  await execute(
    { ...claim, authorization_claimed: false },
    m.dependencies,
    now,
  );

  assert.equal(m.calls.length, 0);
});

test('Timeout records uncertain authorization without retry', async () => {
  const m = mock({ timeout: true });
  const result = await execute(claim, m.dependencies, now);

  assert.equal(result.status, 'authorization_unknown');
  assert.equal(result.reconciliation_required, true);

  assert.deepEqual(m.calls.map(c => c[0]), [
    'authorize', 'unknown',
  ]);

  assert.equal(m.calls[1][2], null);
});

test('Failed HTTP response does not create usable quote', async () => {
  const m = mock({ ok: false, httpStatus: 500 });
  const result = await execute(claim, m.dependencies, now);

  assert.equal(result.status, 'authorization_unknown');
  assert.equal(m.calls[1][0], 'unknown');
});

test('Wrong product response rejected', async () => {
  const body = fixture();
  body.product.id = 11213;

  const m = mock({ body });
  await execute(claim, m.dependencies, now);

  assert.equal(m.calls[1][0], 'unknown');
  assert.equal(m.calls[1][2], null);
});

test('Wrong recipient rejected', async () => {
  const body = fixture();
  body.credit_party_identifier.mobile_number = '+50900000001';

  const m = mock({ body });
  await execute(claim, m.dependencies, now);

  assert.equal(m.calls[1][0], 'unknown');
});

test('Unsupported supplier price precision rejected', async () => {
  const body = fixture();
  body.prices.wholesale.amount = 25.12345;

  const m = mock({ body });
  await execute(claim, m.dependencies, now);

  assert.equal(m.calls[1][0], 'unknown');
});

test('Database failure preserves verified supplier identity', async () => {
  const m = mock({ recordError: true });
  const result = await execute(claim, m.dependencies, now);

  assert.equal(result.status, 'authorization_unknown');

  assert.deepEqual(m.calls.map(c => c[0]), [
    'authorize', 'record', 'unknown',
  ]);

  assert.equal(m.calls[2][2], '123456789');
});

test('Recovery database failure does not resubmit', async () => {
  const m = mock({
    recordError: true,
    recoveryError: true,
  });

  const result = await execute(claim, m.dependencies, now);

  assert.equal(result.recovery_recorded, false);
  assert.equal(result.reconciliation_required, true);

  assert.equal(
    m.calls.filter(c => c[0] === 'authorize').length,
    1,
  );
});

test('Expired supplier quote cannot be accepted', async () => {
  const body = fixture();
  body.confirmation_expiration_date = '2027-01-02T11:00:00Z';

  const m = mock({ body });
  const result = await execute(claim, m.dependencies, now);

  assert.equal(result.status, 'authorization_unknown');
  assert.equal(m.calls[1][0], 'unknown');
});

test('Invalid prepared amount never reaches supplier', async () => {
  const m = mock();

  await assert.rejects(
    () => execute(
      { ...claim, source_amount_cents: 6000 },
      m.dependencies,
      now,
    ),
    /INVALID_RANGED_AUTHORIZATION_REQUEST/,
  );

  assert.equal(m.calls.length, 0);
});
