import test from 'node:test';
import assert from 'node:assert/strict';

const environment = {
  SUPABASE_URL: 'https://local.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'mock-service-key',
  DTONE_API_BASE_URL: 'https://dvs-api.dtone.com/v1',
  DTONE_API_USERNAME: 'mock-user',
  DTONE_API_PASSWORD: 'mock-password',
  DTONE_TRANSACTIONS_PATH: '/sync/transactions',
  DTONE_TRANSACTION_LOOKUP_PATH: '/transactions',
};

globalThis.Deno = {
  env: { get: key => environment[key] },
  serve() {},
};

const {
  handleCommercialRangedSale: handle,
} = await import(
  '../supabase/functions/commercial-ranged-sale/index.ts'
);

const userId = '11111111-1111-4111-8111-111111111111';
const authId = '22222222-2222-4222-8222-222222222222';
const externalId = '33333333-3333-4333-8333-333333333333';
const transactionId = '44444444-4444-4444-8444-444444444444';
const supplierId = '123456789';

const authorizeBody = {
  action: 'authorize',
  account_id: '55555555-5555-4555-8555-555555555555',
  request_id: '66666666-6666-4666-8666-666666666666',
  ranged_product_id: '77777777-7777-4777-8777-777777777777',
  recipient_phone: '+50900000000',
  confirmed_carrier: 'Digicel',
  recipient_confirmed: true,
  source_amount_cents: 2500,
};

const confirmBody = {
  action: 'confirm',
  authorization_id: authId,
  confirmed_carrier: 'Digicel',
  recipient_confirmed: true,
  expected_purchase_cents: 2750,
  expected_selling_cents: 3300,
  expected_recipient_htg: 3500,
};

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function money(amount, unit) {
  return { amount, unit, unit_type: 'CURRENCY' };
}

function mock(options = {}) {
  const calls = [];
  const original = globalThis.fetch;

  const expiry =
    new Date(Date.now() + 30 * 60 * 1000).toISOString();

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const body = init.body ? JSON.parse(init.body) : null;

    calls.push({
      origin: url.origin,
      path: url.pathname,
      body,
    });

    if (url.origin === 'https://local.invalid') {
      if (url.pathname === '/auth/v1/user') {
        return options.invalidSession
          ? response({}, 401)
          : response({ id: userId });
      }

      if (
        url.pathname ===
        '/rest/v1/commercial_supplier_ranged_products'
      ) {
        return response([{
          carrier: options.carrier ?? 'Digicel',
        }]);
      }

      const rpc = url.pathname.split('/').at(-1);

      switch (rpc) {
        case 'commercial_sale_environment':
          return response('production');

        case 'commercial_begin_ranged_authorization':
          assert.equal(body.p_user_id, userId);

          if (options.disabled) {
            return response({
              message: 'COMMERCIAL_RANGED_SALES_DISABLED',
            }, 400);
          }

          return response({
            authorization_id: authId,
            status: options.replay ? 'authorized' : 'authorizing',
            authorization_claimed: !options.replay,
            supplier_environment: 'production',
            supplier_external_reference: externalId,
            supplier_product_id: '42439',
            recipient_phone: authorizeBody.recipient_phone,
            source_amount_cents: 2500,
            source_min_usd: 0.59,
            source_max_usd: 51.32,
          });

        case 'commercial_record_ranged_authorization':
          assert.equal(body.p_supplier_transaction_id, supplierId);
          assert.equal(body.p_recipient_htg, 3500);
          assert.equal(body.p_supplier_cost_cents, 2500);

          return response({
            id: authId,
            status: 'authorized',
          });

        case 'commercial_get_ranged_quote':
          assert.equal(body.p_user_id, userId);

          return response({
            authorization_id: authId,
            status: 'authorized',
            quote_available: true,
            carrier: 'Digicel',
            recipient_phone: authorizeBody.recipient_phone,
            recipient_htg: 3500,
            selling_cents: 3300,
            purchase_cents: 2750,
          });

        case 'commercial_get_ranged_recovery_context':
          assert.equal(body.p_user_id, userId);

          if (options.recoveryDenied) {
            return response({
              message: 'COMMERCIAL_SELLER_REQUIRED',
            }, 400);
          }

          return response({
            authorization_id: authId,
            status: options.cancellation
              ? 'cancellation_unknown'
              : 'confirmation_claimed',
            supplier_environment: 'production',
            supplier_external_reference: externalId,
            supplier_transaction_id: supplierId,
            supplier_product_id: '42439',
            recipient_phone: authorizeBody.recipient_phone,
            source_amount_cents: 2500,
            transaction_id: options.cancellation
              ? null : transactionId,
            transaction_status: options.cancellation
              ? null : 'processing',
          });

        case 'commercial_record_ranged_recovered_cancellation':
          return response({
            authorization_id: authId,
            status: 'cancelled',
          });

        case 'commercial_prepare_ranged_cancellation':
          assert.equal(body.p_user_id, userId);

          if (options.cancelDenied) {
            return response({
              message: 'COMMERCIAL_SELLER_REQUIRED',
            }, 400);
          }

          if (options.missingSupplierId) {
            return response({
              message: 'RANGED_SUPPLIER_ID_UNAVAILABLE',
            }, 400);
          }

          return response({
            authorization_id: authId,
            status: options.alreadyCancelled
              ? 'cancelled'
              : 'cancelling',
            cancellation_claimed: !options.alreadyCancelled,
            supplier_environment: 'production',
            supplier_external_reference: externalId,
            supplier_transaction_id: supplierId,
          });

        case 'commercial_transition_ranged_authorization':
          assert.equal(body.p_action, 'record_cancelled');

          return response({ status: 'cancelled' });

        case 'commercial_prepare_ranged_confirmation':
          if (options.insufficientCredit) {
            return response({
              message: 'INSUFFICIENT_AVAILABLE_CREDIT',
            }, 400);
          }

          return response({
            transaction_id: transactionId,
            status: 'processing',
            confirmation_claimed: !options.replay,
            supplier_environment: 'production',
            supplier_external_reference: externalId,
            supplier_transaction_id: supplierId,
            expires_at: expiry,
          });

        case 'commercial_record_supplier_outcome':
          assert.equal(body.p_transaction_id, transactionId);
          assert.equal(body.p_supplier_transaction_id, supplierId);
          assert.equal(body.p_outcome, 'completed');

          return response(
            '88888888-8888-4888-8888-888888888888'
          );
      }
    }

    if (url.origin === 'https://dvs-api.dtone.com') {
      if (url.pathname === '/v1/sync/transactions') {
        assert.equal(body.auto_confirm, false);
        assert.equal(body.calculation_mode, 'SOURCE_AMOUNT');
        assert.equal(body.source.amount, 25);

        return response({
          id: Number(supplierId),
          external_id: externalId,
          product: {
            id: 42439,
            type: 'RANGED_VALUE_RECHARGE',
          },
          credit_party_identifier: {
            mobile_number: authorizeBody.recipient_phone,
          },
          status: {
            class: { id: 1 },
            message: 'CREATED',
          },
          confirmation_expiration_date: expiry,
          confirmation_date: null,
          requested_values: { source: money(25, 'USD') },
          adjusted_values: {
            source: money(25, 'USD'),
            destination: money(3500, 'HTG'),
          },
          prices: {
            wholesale: { ...money(25, 'USD'), fee: 0 },
          },
        }, 201);
      }

      if (
        url.pathname ===
        `/v1/sync/transactions/${supplierId}/confirm`
      ) {
        return response({});
      }

      if (
        url.pathname === `/v1/transactions/${supplierId}/cancel`
      ) {
        return response({});
      }

      if (url.pathname === '/v1/transactions') {
        assert.equal(
          url.searchParams.get('external_id'), externalId
        );

        return response([{
          id: Number(supplierId),
          external_id: externalId,
          status: options.cancellation
            ? {
                class: { message: 'CANCELLED' },
                message: 'CANCELLED',
              }
            : { message: 'COMPLETED' },
        }]);
      }
    }

    throw new Error(`UNEXPECTED MOCK REQUEST: ${url}`);
  };

  return {
    calls,
    supplierCalls: () => calls.filter(
      call => call.origin === 'https://dvs-api.dtone.com'
    ),
    restore: () => { globalThis.fetch = original; },
  };
}

async function send(body, token = 'mock-user-token') {
  const request = new Request('https://local.invalid/ranged', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

  const result = await handle(request);

  return {
    status: result.status,
    body: await result.json(),
  };
}

test('Authorization creates and stores a supplier quote', async () => {
  const m = mock();

  try {
    const result = await send(authorizeBody);

    assert.equal(result.status, 200);
    assert.equal(result.body.quote.recipient_htg, 3500);
    assert.equal(result.body.quote.selling_cents, 3300);
    assert.equal(m.supplierCalls().length, 1);

    assert.ok(!('supplier_cost_cents' in result.body.quote));
  } finally { m.restore(); }
});

test('Disabled ranged sales never contact supplier', async () => {
  const m = mock({ disabled: true });

  try {
    const result = await send(authorizeBody);

    assert.equal(result.status, 503);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});

test('Carrier mismatch blocks supplier authorization', async () => {
  const m = mock({ carrier: 'Natcom' });

  try {
    const result = await send(authorizeBody);

    assert.equal(result.status, 409);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});

test('Duplicate authorization does not call supplier', async () => {
  const m = mock({ replay: true });

  try {
    const result = await send(authorizeBody);

    assert.equal(result.status, 200);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});

test('Quote retrieval does not call supplier', async () => {
  const m = mock();

  try {
    const result = await send({
      action: 'quote',
      authorization_id: authId,
    });

    assert.equal(result.status, 200);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});

test('Missing or invalid session cannot contact supplier', async () => {
  const m = mock({ invalidSession: true });

  try {
    assert.equal((await send(authorizeBody, '')).status, 401);
    assert.equal((await send(authorizeBody)).status, 401);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});

test('Confirmation reserves before confirming existing transaction', async () => {
  const m = mock();

  try {
    const result = await send(confirmBody);

    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'completed');

    assert.deepEqual(
      m.supplierCalls().map(c => c.path),
      [
        `/v1/sync/transactions/${supplierId}/confirm`,
        '/v1/transactions',
      ],
    );

    const reserve = m.calls.findIndex(c =>
      c.path.endsWith('/commercial_prepare_ranged_confirmation')
    );

    const confirm = m.calls.findIndex(c =>
      c.path.endsWith('/confirm')
    );

    assert.ok(reserve >= 0 && reserve < confirm);
  } finally { m.restore(); }
});

test('Insufficient wallet credit prevents confirmation', async () => {
  const m = mock({ insufficientCredit: true });

  try {
    const result = await send(confirmBody);

    assert.equal(result.status, 409);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});

test('Duplicate confirmation does not contact supplier', async () => {
  const m = mock({ replay: true });

  try {
    const result = await send(confirmBody);

    assert.equal(result.status, 202);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});


test('Authenticated cancellation confirms supplier outcome', async () => {
  const m = mock({ cancellation: true, disabled: true });

  try {
    const result = await send({
      action: 'cancel',
      authorization_id: authId,
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'cancelled');

    assert.deepEqual(
      m.supplierCalls().map(c => c.path),
      [
        `/v1/transactions/${supplierId}/cancel`,
        '/v1/transactions',
      ],
    );

    assert.ok(!m.calls.some(c =>
      c.path.endsWith('/commercial_sale_environment')
    ));
  } finally { m.restore(); }
});

test('Unauthorized cancellation never contacts supplier', async () => {
  const m = mock({ cancelDenied: true });

  try {
    const result = await send({
      action: 'cancel',
      authorization_id: authId,
    });

    assert.equal(result.status, 403);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});

test('Unknown supplier ID requires recovery before cancellation', async () => {
  const m = mock({ missingSupplierId: true });

  try {
    const result = await send({
      action: 'cancel',
      authorization_id: authId,
    });

    assert.equal(result.status, 409);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});

test('Completed cancellation replay makes no supplier request', async () => {
  const m = mock({ alreadyCancelled: true });

  try {
    const result = await send({
      action: 'cancel',
      authorization_id: authId,
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'cancelled');
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});


test('Recovery settles interrupted confirmation without another send', async () => {
  const m = mock({ disabled: true });

  try {
    const result = await send({
      action: 'recover',
      authorization_id: authId,
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.transaction_status, 'completed');

    assert.deepEqual(
      m.supplierCalls().map(c => c.path),
      ['/v1/transactions'],
    );
  } finally { m.restore(); }
});

test('Recovery reconciles cancellation without resending cancellation', async () => {
  const m = mock({ cancellation: true });

  try {
    const result = await send({
      action: 'recover',
      authorization_id: authId,
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'cancelled');

    assert.deepEqual(
      m.supplierCalls().map(c => c.path),
      ['/v1/transactions'],
    );
  } finally { m.restore(); }
});

test('Unauthorized recovery makes no supplier request', async () => {
  const m = mock({ recoveryDenied: true });

  try {
    const result = await send({
      action: 'recover',
      authorization_id: authId,
    });

    assert.equal(result.status, 403);
    assert.equal(m.supplierCalls().length, 0);
  } finally { m.restore(); }
});
