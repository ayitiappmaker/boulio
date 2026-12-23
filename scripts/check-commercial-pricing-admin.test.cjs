const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');
const ts = require('typescript');

const code = ts.transpileModule(
  fs.readFileSync(
    'supabase/functions/admin-fulfillment-action/index.ts',
    'utf8'
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }
).outputText;

const adminId = '11111111-1111-4111-8111-111111111111';
const productId = '22222222-2222-4222-8222-222222222222';

async function run(body, options = {}) {
  let handler;
  const calls = [];

  const context = {
    exports: {},
    require: name => ({
      '../_shared/autoFulfillment.ts': {
        isAutoFulfillmentEnabled: () => false,
      },
      '../_shared/manualRefundReconciliation.ts': {},
    }[name] || {}),
    Deno: {
      serve: h => handler = h,
      env: {
        get: key => ({
          SUPABASE_URL: 'http://mock.local',
          SUPABASE_SERVICE_ROLE_KEY: 'service',
          FULFILLMENT_ADMIN_SECRET: 'secret',
          FULFILLMENT_ADMIN_EMAILS: 'admin@example.com',
        }[key]),
      },
    },
    fetch: async (url, init = {}) => {
      calls.push({
        url,
        method: init.method || 'GET',
        body: init.body ? JSON.parse(init.body) : null,
      });

      if (url.endsWith('/auth/v1/user')) {
        return Response.json({
          id: adminId,
          email: options.email || 'admin@example.com',
        });
      }

      if (url.includes('/commercial_supplier_products?')) {
        return Response.json([{ id: productId }]);
      }

      if (url.includes('/commercial_wholesale_pricing_rules?')) {
        return Response.json([
          { pricing_method: 'percentage_markup', pricing_value: 10 },
        ]);
      }

      if (url.endsWith('/rpc/commercial_admin_set_wholesale_markup')) {
        return Response.json({ pricing_value: 15 });
      }

      if (url.endsWith('/rpc/commercial_admin_remove_wholesale_override')) {
        if (options.missingDefault) {
          return Response.json(
            { message: 'DEFAULT_PRICING_REQUIRED' },
            { status: 400 }
          );
        }

        return Response.json({ changed: true });
      }

      throw Error('Unexpected fetch: ' + url);
    },
    Response,
    Request,
    AbortSignal,
    console,
    URLSearchParams,
    TextEncoder,
    crypto: globalThis.crypto,
    JSON,
    Object,
    Number,
    String,
    Array,
    Math,
    RegExp,
  };

  vm.runInNewContext(code, context);

  const response = await handler(new Request('http://local', {
    method: 'POST',
    headers: options.noToken
      ? {}
      : { Authorization: 'Bearer token' },
    body: JSON.stringify(body),
  }));

  return {
    status: response.status,
    body: await response.json(),
    calls,
  };
}

(async () => {
  const read = {
    action: 'commercial_pricing',
    supplier_environment: 'preproduction',
  };

  const update = {
    action: 'commercial_set_wholesale_markup',
    supplier_environment: 'preproduction',
    supplier_product_id: null,
    markup: 15,
  };

  const remove = {
    action: 'commercial_remove_wholesale_override',
    supplier_environment: 'preproduction',
    supplier_product_id: productId,
  };

  let r = await run(read);
  assert.equal(r.status, 200);
  assert.equal(r.body.products.length, 1);
  assert.equal(r.body.rules.length, 1);
  console.log('PASS: Administrator pricing read');

  r = await run(update);
  assert.equal(r.status, 200);
  assert.equal(r.calls[1].body.p_markup, 15);
  console.log('PASS: Default markup update');

  r = await run({
    ...update,
    supplier_product_id: productId,
  });
  assert.equal(r.status, 200);
  assert.equal(r.calls[1].body.p_product_id, productId);
  console.log('PASS: Product override update');

  r = await run({
    ...update,
    admin_user_id: productId,
  });
  assert.equal(r.calls[1].body.p_admin_user_id, adminId);
  console.log('PASS: Verified administrator identity enforced');

  r = await run(remove);
  assert.equal(r.status, 200);
  assert.equal(r.body.result.changed, true);
  console.log('PASS: Override removal');

  r = await run(remove, { missingDefault: true });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'DEFAULT_PRICING_REQUIRED');
  console.log('PASS: Missing default error propagated');

  for (const request of [read, update, remove]) {
    r = await run(request, { email: 'agent@example.com' });
    assert.equal(r.status, 403);
    assert.equal(r.calls.length, 1);
  }
  console.log('PASS: Unauthorized pricing actions denied');

  r = await run(update, { noToken: true });
  assert.equal(r.status, 401);
  assert.equal(r.calls.length, 0);
  console.log('PASS: Missing authentication rejected');

  for (const invalid of [
    { ...update, markup: -10 },
    { ...update, markup: '15' },
    { ...update, supplier_environment: 'invalid' },
    { ...update, supplier_product_id: 'invalid' },
    { ...remove, supplier_product_id: null },
  ]) {
    r = await run(invalid);
    assert.equal(r.status, 400);
    assert.equal(r.calls.length, 1);
  }
  console.log('PASS: Invalid pricing requests rejected');

  for (const request of [update, remove]) {
    const omitted = { ...request };
    delete omitted.supplier_product_id;

    r = await run(omitted);

    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'INVALID_PRICING_REQUEST');
    assert.equal(r.calls.length, 1);

    console.log(
      `PASS: Omitted product identifier rejected for ${request.action}`
    );
  }


  console.log('ADMIN_PRICING_API_VALIDATION=PASS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
