const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require(process.cwd() + '/node_modules/typescript');

const root = 'supabase/functions/';

function compile(path) {
  return ts.transpileModule(
    fs.readFileSync(root + path, 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
}

function load(path, modules = {}) {
  const exports = {};
  vm.runInNewContext(compile(path), {
    exports,
    require: name => modules[name] || {},
    console,
  });
  return exports;
}

const outcome = load('_shared/commercialSupplierOutcome.ts');

const execution = load('_shared/commercialSaleExecution.ts', {
  './commercialSupplierOutcome.ts': outcome,
});

const code = compile('admin-fulfillment-action/index.ts');

const originalId = '11111111-1111-4111-8111-111111111111';
const replacementId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const originalRef = '44444444-4444-4444-8444-444444444444';
const replacementRef = '55555555-5555-4555-8555-555555555555';
const adminId = '66666666-6666-4666-8666-666666666666';

async function run(options = {}) {
  let handler;
  const calls = [];
  const count = {
    lookup: 0,
    prepare: 0,
    submit: 0,
    settle: 0,
    audit: 0,
  };

  const modules = {
    '../_shared/autoFulfillment.ts': {
      isAutoFulfillmentEnabled: () => false,
    },

    '../_shared/manualRefundReconciliation.ts': {},

    '../_shared/commercialSaleExecution.ts': execution,

    '../_shared/commercialSupplierOutcome.ts': outcome,

    '../_shared/commercialDtoneConfig.ts': {
      getCommercialDtoneConfig: () => {
        if (options.configFailure) throw Error('config');
        return {};
      },
    },

    '../_shared/supplierRecovery.ts': {
      interpretSupplierLookup: input => input.body,
    },

    '../_shared/commercialDtoneClient.ts': {
      submitCommercialDtone: async payload => {
        count.submit++;
        assert.equal(payload.external_id, replacementRef);
        assert.equal(payload.product_id, '3915');
        assert.equal(payload.auto_confirm, true);

        if (options.submitFailure) {
          throw Error('uncertain submission');
        }

        return { ok: true, httpStatus: 200 };
      },

      lookupCommercialDtone: async externalId => {
        count.lookup++;

        const original = externalId === originalRef;

        return {
          httpStatus: 200,
          body: {
            kind: 'transaction',
            externalId: original && options.referenceMismatch
              ? replacementRef
              : externalId,
            transactionId: original
              ? options.supplierId || 'supplier-original'
              : 'supplier-replacement',
            disposition: original
              ? options.disposition || 'rejected'
              : options.replacementDisposition || 'delivered',
          },
        };
      },
    },
  };

  const context = {
    exports: {},
    require: name => modules[name] || {},
    Deno: {
      serve: h => handler = h,
      env: {
        get: key => ({
          SUPABASE_URL: 'http://mock.local',
          SUPABASE_SERVICE_ROLE_KEY: 'service',
          FULFILLMENT_ADMIN_SECRET: 'secret',
          FULFILLMENT_ADMIN_EMAILS: 'admin@example.com',
          COMMERCIAL_SANDBOX_SALES_ENABLED:
            options.disabled ? 'false' : 'true',
        })[key],
      },
    },

    fetch: async (url, opts) => {
      calls.push(url);

      if (url.endsWith('/auth/v1/user')) {
        return Response.json({
          id: adminId,
          email: options.email || 'admin@example.com',
        });
      }

      if (url.includes('/fulfillment_action_logs')) {
        count.audit++;
        return new Response(null, {
          status: options.auditFailure ? 503 : 201,
        });
      }

      if (url.includes('/commercial_transactions?')) {
        return Response.json([{
          id: originalId,
          status: options.status || 'failed',
          supplier: 'dtone',
          supplier_environment: 'preproduction',
          supplier_transaction_id: 'supplier-original',
          supplier_external_reference: originalRef,
          failure_code: 'SUPPLIER_REJECTED',
        }]);
      }

      if (url.endsWith('/rpc/commercial_sale_environment')) {
        return Response.json(
          options.environment || 'preproduction'
        );
      }

      if (url.endsWith('/rpc/commercial_prepare_reprocessing')) {
        count.prepare++;

        const args = JSON.parse(opts.body);

        assert.equal(args.p_admin_user_id, adminId);
        assert.equal(args.p_original_transaction_id, originalId);
        assert.equal(args.p_request_id, requestId);
        assert.equal(args.p_verified_external_reference, originalRef);
        assert.equal(
          args.p_verified_supplier_transaction_id,
          'supplier-original'
        );

        if (options.prepareFailure) {
          return Response.json({}, { status: 409 });
        }

        return Response.json({
          transaction_id: replacementId,
          status: options.idempotent ? 'completed' : 'processing',
          submission_authorized: !options.idempotent,
          supplier_environment: 'preproduction',
          supplier_product_id: '3915',
          supplier_external_reference: replacementRef,
          recipient_phone: '+50900000000',
        });
      }

      if (url.endsWith('/rpc/commercial_record_supplier_outcome')) {
        count.settle++;

        const args = JSON.parse(opts.body);
        assert.equal(args.p_transaction_id, replacementId);
        assert.equal(args.p_external_reference, replacementRef);
        assert.equal(
          args.p_outcome,
          options.replacementDisposition === 'rejected'
            ? 'failed'
            : 'completed'
        );

        return Response.json(replacementId);
      }

      throw Error('Unexpected fetch: ' + url);
    },

    Response, Request, console, URLSearchParams,
    TextEncoder, crypto: globalThis.crypto,
    JSON, Object, Number, String, Array,
    Math, RegExp, AbortSignal,
  };

  vm.runInNewContext(code, context);

  const response = await handler(new Request('http://local', {
    method: 'POST',
    headers: { Authorization: 'Bearer token' },
    body: JSON.stringify({
      action: 'commercial_reprocess',
      transaction_id: originalId,
      request_id: requestId,
      reprocessing_reason: options.reason ?? 'Confirmed supplier rejection',
    }),
  }));

  return {
    status: response.status,
    body: await response.json(),
    count,
    calls,
  };
}

const blocked = [
  ['non-admin denied', { email: 'other@example.com' }, 403],
  ['invalid reason', { reason: 'bad' }, 400],
  ['audit unavailable', { auditFailure: true }, 503],
  ['completed original', { status: 'completed' }, 409],
  ['supplier pending', { disposition: 'pending' }, 409],
  ['supplier delivered', { disposition: 'delivered' }, 409],
  ['supplier ID mismatch', { supplierId: 'different' }, 409],
  ['external reference mismatch', { referenceMismatch: true }, 409],
  ['environment mismatch', { environment: 'production' }, 409],
  ['sandbox sales disabled', { disabled: true }, 503],
  ['supplier config unavailable', { configFailure: true }, 503],
];

for (const [name, options, expected] of blocked) {
  test(name, async () => {
    const result = await run(options);
    assert.equal(result.status, expected);
    assert.equal(result.count.prepare, 0);
    assert.equal(result.count.submit, 0);
    assert.equal(result.count.settle, 0);
  });
}

test('confirmed rejection submits and settles once', async () => {
  const result = await run();
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'completed');
  assert.equal(result.count.prepare, 1);
  assert.equal(result.count.submit, 1);
  assert.equal(result.count.settle, 1);
  assert.equal(result.count.lookup, 2);
});

test('idempotent replacement never submits again', async () => {
  const result = await run({ idempotent: true });
  assert.equal(result.status, 200);
  assert.equal(result.body.idempotent, true);
  assert.equal(result.count.submit, 0);
  assert.equal(result.count.settle, 0);
});

test('reservation rejection prevents submission', async () => {
  const result = await run({ prepareFailure: true });
  assert.equal(result.status, 503);
  assert.equal(result.count.prepare, 1);
  assert.equal(result.count.submit, 0);
});

test('uncertain replacement requires reconciliation', async () => {
  const result = await run({
    submitFailure: true,
    replacementDisposition: 'pending',
  });

  assert.equal(result.status, 202);
  assert.equal(result.body.reconciliation_required, true);
  assert.equal(result.count.submit, 1);
  assert.equal(result.count.settle, 0);
});

test('definitively rejected replacement settles failed', async () => {
  const result = await run({
    replacementDisposition: 'rejected',
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'failed');
  assert.equal(result.count.submit, 1);
  assert.equal(result.count.settle, 1);
});
