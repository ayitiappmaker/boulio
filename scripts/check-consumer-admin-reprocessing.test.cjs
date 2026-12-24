const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require(process.cwd() + '/node_modules/typescript');

const root = 'supabase/functions/';
const orderId = '11111111-1111-4111-8111-111111111111';
const adminId = '66666666-6666-4666-8666-666666666666';
const reference = 'synthetic-supplier-reference';

const code = ts.transpileModule(
  fs.readFileSync(root + 'admin-fulfillment-action/index.ts', 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;

async function run(options = {}) {
  let handler;
  const events = [];
  const audits = [];
  const forwarded = [];

  const order = {
    id: orderId,
    status: 'paid',
    payment_status: 'paid',
    supplier_status: options.status ?? 'failed',
    supplier_reference:
      options.reference === undefined
        ? reference
        : options.reference,
  };

  vm.runInNewContext(code, {
    exports: {},
    require: name => name.includes('autoFulfillment')
      ? { isAutoFulfillmentEnabled: () => false }
      : {},
    Deno: {
      serve: h => handler = h,
      env: {
        get: key => ({
          SUPABASE_URL: 'http://mock.local',
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service',
          FULFILLMENT_ADMIN_SECRET: 'synthetic-secret',
          FULFILLMENT_ADMIN_EMAILS: 'admin@example.com',
        })[key],
      },
    },
    fetch: async (url, opts = {}) => {
      if (url.endsWith('/auth/v1/user')) {
        return Response.json({
          id: adminId,
          email: options.email ?? 'admin@example.com',
        });
      }

      if (url.includes('/topup_orders?')) {
        return Response.json([order]);
      }

      if (url.includes('/fulfillment_action_logs')) {
        events.push('audit');
        audits.push(JSON.parse(opts.body));

        return new Response(null, {
          status: options.auditFailure ? 503 : 201,
        });
      }

      if (url.endsWith('/functions/v1/fulfill-topup')) {
        events.push('forward');
        forwarded.push(JSON.parse(opts.body));

        return Response.json({
          ok: true,
          code: 'SYNTHETIC_SUCCESS',
        });
      }

      throw Error('Unexpected fetch: ' + url);
    },
    Response, Request, console, URLSearchParams,
    TextEncoder, crypto: globalThis.crypto,
    JSON, Object, Number, String, Array,
    Math, RegExp, AbortSignal,
  });

  const response = await handler(new Request('http://local', {
    method: 'POST',
    headers: { Authorization: 'Bearer synthetic-token' },
    body: JSON.stringify({
      action: options.action ?? 'live_manual',
      target_type: 'topup_order',
      target_id: orderId,
      reprocessing_reason: options.reason,
      recovery_authorized_reference: 'untrusted-client-reference',
    }),
  }));

  return {
    status: response.status,
    body: await response.json(),
    events,
    audits,
    forwarded,
  };
}

for (const reason of [undefined, '', 'abc', 'x'.repeat(501), 123]) {
  test('invalid recovery reason: ' + String(reason).slice(0, 20), async () => {
    const result = await run({ reason });

    assert.equal(result.status, 400);
    assert.equal(result.body.code, 'INVALID_REPROCESSING_REASON');
    assert.equal(result.forwarded.length, 0);
  });
}

test('audit failure blocks forwarding', async () => {
  const result = await run({
    reason: 'Confirmed supplier rejection',
    auditFailure: true,
  });

  assert.equal(result.status, 503);
  assert.equal(result.forwarded.length, 0);
  assert.equal(result.audits.length, 1);
});

for (const status of ['failed', 'pending']) {
  test(status + ' recovery audits before forwarding', async () => {
    const result = await run({
      status,
      reason: '  Confirmed recovery required  ',
    });

    assert.equal(result.status, 200);
    assert.equal(result.events[0], 'audit');
    assert.equal(result.events[1], 'forward');
    assert.equal(result.audits[0].admin_user_id, adminId);
    assert.equal(
      result.audits[0].response_code,
      'CONSUMER_REPROCESSING_REQUESTED',
    );
    assert.equal(
      result.audits[0].safe_response.reprocessing_reason,
      'Confirmed recovery required',
    );
    assert.equal(
      result.forwarded[0].recovery_authorized_reference,
      reference,
    );
  });
}

test('first send does not require recovery reason', async () => {
  const result = await run({
    reference: null,
    status: 'not_started',
  });

  assert.equal(result.status, 200);
  assert.equal(result.events[0], 'forward');
  assert.equal(
    result.forwarded[0].recovery_authorized_reference,
    null,
  );
});

test('status reconciliation requires no recovery reason', async () => {
  const result = await run({ action: 'check_status' });

  assert.equal(result.status, 200);
  assert.equal(result.events[0], 'forward');
  assert.equal(result.forwarded[0].mode, 'check_status');
  assert.equal(
    result.forwarded[0].recovery_authorized_reference,
    null,
  );
});

test('non-administrator cannot authorize recovery', async () => {
  const result = await run({
    email: 'customer@example.com',
    reason: 'Confirmed recovery required',
  });

  assert.equal(result.status, 403);
  assert.equal(result.forwarded.length, 0);
  assert.equal(result.audits.length, 0);
});
