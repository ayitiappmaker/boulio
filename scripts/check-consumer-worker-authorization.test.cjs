const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require(process.cwd() + '/node_modules/typescript');

const source = fs.readFileSync(
  'supabase/functions/fulfill-topup/index.ts',
  'utf8',
);

const ast = ts.createSourceFile(
  'index.ts',
  source,
  ts.ScriptTarget.Latest,
  true,
);

const fn = ast.statements.find(
  node => ts.isFunctionDeclaration(node) &&
    node.name?.text === 'runLiveManualFulfillment',
);

assert.ok(fn, 'Worker function must exist');

const code = ts.transpileModule(
  fn.getText(ast),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  },
).outputText;

const reference = 'synthetic-reference';
const stop = new Error('SYNTHETIC_CLAIM_BOUNDARY');

async function run({
  authorization = null,
  status = 'failed',
  storedReference = reference,
} = {}) {
  const calls = { recovery: 0, firstSend: 0 };

  const context = {
    getDtoneConfig: () => ({ ok: true }),
    normalizeText: value => value?.trim() || null,
    errorResponse: (id, dryRun, code, message) => ({
      ok: false,
      code,
      message,
    }),
    claimSupplierRecovery: async () => {
      calls.recovery++;
      throw stop;
    },
    claimTopUpFulfillment: async () => {
      calls.firstSend++;
      throw stop;
    },
  };

  vm.runInNewContext(code, context);

  let result;

  try {
    result = await context.runLiveManualFulfillment(
      'http://mock.local',
      'synthetic-service',
      {
        order: {
          id: 'synthetic-order',
          supplier_reference: storedReference,
          supplier_status: status,
        },
      },
      authorization,
    );
  } catch (error) {
    if (error !== stop) throw error;
    result = { reachedClaim: true };
  }

  return { result, calls };
}

for (const status of ['failed', 'pending']) {
  test(status + ': missing authorization blocks recovery', async () => {
    const { result, calls } = await run({ status });

    assert.equal(result.httpStatus, 409);
    assert.equal(
      result.response.code,
      'RECOVERY_AUTHORIZATION_REQUIRED',
    );
    assert.equal(calls.recovery, 0);
    assert.equal(calls.firstSend, 0);
  });

  test(status + ': matching authorization reaches recovery', async () => {
    const { result, calls } = await run({
      status,
      authorization: reference,
    });

    assert.equal(result.reachedClaim, true);
    assert.equal(calls.recovery, 1);
    assert.equal(calls.firstSend, 0);
  });
}

test('mismatched reference blocks recovery', async () => {
  const { result, calls } = await run({
    authorization: 'stale-reference',
  });

  assert.equal(result.httpStatus, 409);
  assert.equal(calls.recovery, 0);
  assert.equal(calls.firstSend, 0);
});

test('stale recovery cannot become first-send', async () => {
  const { result, calls } = await run({
    authorization: reference,
    status: 'not_started',
    storedReference: null,
  });

  assert.equal(result.httpStatus, 409);
  assert.equal(calls.recovery, 0);
  assert.equal(calls.firstSend, 0);
});

test('ordinary first-send reaches existing claim', async () => {
  const { result, calls } = await run({
    status: 'not_started',
    storedReference: null,
  });

  assert.equal(result.reachedClaim, true);
  assert.equal(calls.firstSend, 1);
  assert.equal(calls.recovery, 0);
});
