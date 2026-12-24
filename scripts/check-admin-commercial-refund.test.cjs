const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require(process.cwd() + '/node_modules/typescript');

const requestId = '11111111-1111-4111-8111-111111111111';
const executionId = '22222222-2222-4222-8222-222222222222';
const accountId = '33333333-3333-4333-8333-333333333333';
const fundingId = '44444444-4444-4444-8444-444444444444';
const ownerId = '55555555-5555-4555-8555-555555555555';
const adminId = '66666666-6666-4666-8666-666666666666';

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

async function run(options = {}) {
  let handler;
  const events = [];
  const mockErrors = [];

  const action = options.action ?? 'commercial_refund_execute';

  const request = {
    id: requestId,
    account_id: accountId,
    funding_id: fundingId,
    status: options.requestStatus ?? 'approved',
  };

  const funding = {
    id: fundingId,
    account_id: accountId,
    created_by: ownerId,
    total_cents: 5200,
    status: 'credited',
    stripe_environment: 'test',
    stripe_payment_intent_id: 'pi_synthetic',
    ...options.fundingOverride,
  };

  const execution = {
    execution_id: executionId,
    request_id: requestId,
    account_id: accountId,
    funding_id: fundingId,
    stripe_environment: 'test',
    stripe_payment_intent_id: 'pi_synthetic',
    stripe_refund_id: null,
    amount_cents: 2000,
    execution_status: options.status ?? 'submitting',
    ...options.executionOverride,
  };

  const evidence = {
    outcome: options.outcome ?? 'succeeded',
    stripeRefundId: 're_synthetic',
    paymentIntentId: 'pi_synthetic',
    amountCents: 2000,
    currency: 'usd',
  };

  function checked(fn) {
    return async (...args) => {
      try {
        return await fn(...args);
      } catch (error) {
        mockErrors.push(error);
        throw error;
      }
    };
  }

  vm.runInNewContext(code, {
    exports: {},
    require: name => {
      if (!name.includes('stripeRefundExecution')) {
        return {};
      }

      return {
        parseRefundEnvironment: value =>
          value === 'false' ? 'test' : null,

        verifyStripeRefundPayment: checked(async input => {
          events.push('payment-verify');

          assert.equal(input.targetType, 'commercial_funding');
          assert.equal(input.accountId, accountId);
          assert.equal(input.orderId, fundingId);
          assert.equal(input.userId, ownerId);
          assert.equal(input.orderTotalCents, 5200);
          assert.equal(input.refundAmountCents, 2000);
          assert.equal(input.environment, 'test');

          return options.invalidPayment
            ? { ok: false, code: 'PAYMENT_MISMATCH' }
            : { ok: true };
        }),

        submitStripeRefund: checked(async input => {
          events.push('stripe-submit');

          assert.equal(input.submissionAuthorized, true);
          assert.equal(input.targetType, 'commercial_funding');
          assert.equal(input.accountId, accountId);
          assert.equal(input.orderId, fundingId);
          assert.equal(input.requestId, executionId);
          assert.equal(input.amountCents, 2000);
          assert.equal(
            input.idempotencyKey,
            'boulio-commercial-refund-' + executionId
          );

          return options.unknown
            ? { outcome: 'outcome_unknown', code: 'TIMEOUT' }
            : evidence;
        }),

        recoverStripeRefund: checked(async input => {
          events.push('stripe-read');

          assert.equal(input.targetType, 'commercial_funding');
          assert.equal(input.requestId, executionId);
          assert.equal(input.accountId, accountId);
          assert.equal(input.orderId, fundingId);
          assert.equal(input.userId, ownerId);
          assert.equal(input.orderTotalCents, 5200);

          return options.unknown
            ? { outcome: 'outcome_unknown', code: 'NOT_LOCATED' }
            : evidence;
        }),
      };
    },

    Deno: {
      serve: h => handler = h,
      env: {
        get: key => ({
          SUPABASE_URL: 'http://mock.local',
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service',
          FULFILLMENT_ADMIN_SECRET: 'synthetic-secret',
          FULFILLMENT_ADMIN_EMAILS: 'admin@example.com',
          STRIPE_EXPECTED_LIVEMODE:
            options.invalidEnvironment ? 'invalid' : 'false',
          STRIPE_SECRET_KEY: 'sk_test_synthetic',
          BOULIO_ADMIN_COMMERCIAL_REFUND_EXECUTION_ENABLED:
            options.enabled === false ? undefined : 'enabled',
        })[key],
      },
    },

    fetch: checked(async (url, opts = {}) => {
      if (url.endsWith('/auth/v1/user')) {
        return Response.json({
          id: adminId,
          email: options.email ?? 'admin@example.com',
        });
      }

      if (url.includes('/commercial_refund_requests?')) {
        return Response.json([request]);
      }

      if (url.includes('/commercial_refund_executions?')) {
        if (action === 'commercial_refund_executions') {
          return Response.json(
            url.includes('not.in.')
              ? (options.activeRows ?? [])
              : (options.history ?? [])
          );
        }

        return Response.json(
          options.existing ||
          action !== 'commercial_refund_execute'
            ? [execution]
            : []
        );
      }

      if (url.includes('/commercial_credit_fundings?')) {
        return Response.json([funding]);
      }

      if (url.includes('/fulfillment_action_logs')) {
        events.push('audit');

        const payload = JSON.parse(opts.body);
        assert.equal(payload.admin_user_id, adminId);
        assert.equal(payload.target_id, requestId);

        return new Response(null, {
          status: options.auditFailure ? 503 : 201,
        });
      }

      if (url.endsWith('/rpc/commercial_prepare_refund_execution')) {
        events.push('prepare');

        const p = JSON.parse(opts.body);

        assert.equal(p.p_execution_id, executionId);
        assert.equal(p.p_request_id, requestId);
        assert.equal(p.p_admin_user_id, adminId);
        assert.equal(p.p_amount_cents, 2000);
        assert.equal(p.p_environment, 'test');

        return Response.json({
          result: options.prepareResult ?? 'prepared',
          execution_id: executionId,
          execution_status: 'prepared',
          submission_authorized: false,
        });
      }

      if (url.endsWith('/rpc/commercial_claim_refund_submission')) {
        events.push('claim');

        if (options.claimUnavailable) {
          return new Response(null, { status: 503 });
        }

        return Response.json({
          result: options.claimDenied
            ? 'submission_denied' : 'claimed',
          submission_authorized: !options.claimDenied,
          execution_id: executionId,
          request_id: requestId,
          account_id: accountId,
          funding_id: fundingId,
          payment_intent_id: 'pi_synthetic',
          stripe_environment: 'test',
          amount_cents: 2000,
          idempotency_key:
            'boulio-commercial-refund-' + executionId,
          ...options.claimOverride,
        });
      }

      if (url.endsWith('/rpc/commercial_record_refund_outcome')) {
        events.push('reconcile');

        const p = JSON.parse(opts.body);

        assert.equal(p.p_execution_id, executionId);
        assert.equal(p.p_environment, 'test');
        assert.equal(
          p.p_outcome,
          options.unknown ? 'outcome_unknown' : evidence.outcome
        );
        assert.equal(
          p.p_stripe_refund_id,
          options.unknown ? null : evidence.stripeRefundId
        );

        if (options.persistenceFailure) {
          return new Response(null, { status: 503 });
        }

        const status = options.persistedStatus ??
          (options.unknown ? 'outcome_unknown' :
            evidence.outcome === 'succeeded'
              ? 'reconciled' : evidence.outcome);

        return Response.json({
          result: status,
          execution_id: executionId,
          execution_status: status,
          stripe_refund_id:
            options.unknown ? null : evidence.stripeRefundId,
        });
      }

      if (url.endsWith('/rpc/commercial_cancel_prepared_refund')) {
        events.push('cancel');

        const p = JSON.parse(opts.body);

        assert.equal(p.p_execution_id, executionId);
        assert.equal(p.p_admin_user_id, adminId);
        assert.equal(p.p_environment, 'test');

        if (options.cancelRace) {
          return new Response(null, { status: 409 });
        }

        return Response.json({
          result: 'canceled_before_submission',
          execution_id: executionId,
          execution_status: 'failed',
          canceled_by: adminId,
        });
      }

      throw new Error('Unexpected fetch: ' + url);
    }),

    Response, Request, console, URLSearchParams,
    TextEncoder, crypto: globalThis.crypto,
    JSON, Object, Number, String, Array,
    Math, RegExp, AbortSignal,
  });

  const response = await handler(new Request('http://local', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer synthetic-token',
    },
    body: JSON.stringify({
      action,
      request_id: requestId,
      execution_id: executionId,
      refund_amount_cents: 2000,
      refund_reason: 'Synthetic commercial refund test',
      confirmation: action === 'commercial_refund_cancel'
        ? 'CANCEL_REFUND' : 'EXECUTE_REFUND',
      ...options.bodyOverride,
    }),
  }));

  assert.equal(mockErrors.length, 0,
    mockErrors.map(e => String(e)).join('\n'));

  const submissions = events.filter(
    e => e === 'stripe-submit'
  ).length;

  assert.ok(submissions <= 1);

  if (action !== 'commercial_refund_execute') {
    assert.equal(submissions, 0);
  }

  return {
    status: response.status,
    body: await response.json(),
    events,
  };
}

test('Commercial execution submits and reconciles once', async () => {
  const r = await run();

  assert.equal(r.status, 200);
  assert.equal(r.body.execution_status, 'reconciled');

  assert.deepEqual(r.events, [
    'payment-verify', 'audit', 'prepare', 'claim',
    'stripe-submit', 'reconcile', 'audit',
  ]);
});

for (const [name, options, status] of [
  ['disabled execution', { enabled: false }, 403],
  ['nonadministrator', { email: 'other@example.com' }, 403],
  ['invalid environment', { invalidEnvironment: true }, 503],
  ['missing confirmation', {
    bodyOverride: { confirmation: '' },
  }, 400],
  ['invalid amount', {
    bodyOverride: { refund_amount_cents: -1 },
  }, 400],
  ['unapproved request', { requestStatus: 'pending' }, 409],
  ['wrong funding account', {
    fundingOverride: { account_id: ownerId },
  }, 409],
  ['invalid Stripe payment', { invalidPayment: true }, 409],
  ['mandatory audit failure', { auditFailure: true }, 503],
  ['existing unresolved execution', { existing: true }, 409],
  ['prepare replay', { prepareResult: 'idempotent_replay' }, 409],
  ['claim denied', { claimDenied: true }, 409],
  ['claim unavailable', { claimUnavailable: true }, 503],
  ['claim amount mismatch', {
    claimOverride: { amount_cents: 2001 },
  }, 409],
  ['claim account mismatch', {
    claimOverride: { account_id: ownerId },
  }, 409],
  ['claim idempotency mismatch', {
    claimOverride: { idempotency_key: 'wrong' },
  }, 409],
]) {
  test(`Commercial execution rejects ${name}`, async () => {
    const r = await run(options);

    assert.equal(r.status, status);
    assert.ok(!r.events.includes('stripe-submit'));
  });
}

for (const [name, options, status, expected] of [
  ['uncertain Stripe outcome', {
    unknown: true,
  }, 202, 'outcome_unknown'],
  ['pending Stripe refund', {
    outcome: 'pending',
  }, 202, 'pending'],
  ['failed Stripe refund', {
    outcome: 'failed',
  }, 409, 'failed'],
  ['ledger reconciliation required', {
    persistedStatus: 'reconciliation_required',
  }, 202, 'reconciliation_required'],
  ['persistence unavailable', {
    persistenceFailure: true,
  }, 503, undefined],
]) {
  test(`Commercial execution handles ${name}`, async () => {
    const r = await run(options);

    assert.equal(r.status, status);
    assert.equal(r.body.execution_status, expected);

    assert.equal(
      r.events.filter(e => e === 'stripe-submit').length,
      1
    );

    assert.equal(
      r.body.recovery_required,
      expected !== 'failed'
    );
  });
}

test('Commercial recovery works with execution disabled', async () => {
  const r = await run({
    action: 'commercial_refund_recover',
    enabled: false,
  });

  assert.equal(r.status, 200);
  assert.equal(r.body.execution_status, 'reconciled');
  assert.deepEqual(r.events, [
    'audit', 'stripe-read', 'reconcile', 'audit',
  ]);
});

for (const [name, options, status] of [
  ['prepared execution', { status: 'prepared' }, 409],
  ['cross-environment execution', {
    executionOverride: { stripe_environment: 'live' },
  }, 409],
  ['audit unavailable', { auditFailure: true }, 503],
  ['terminal execution', { status: 'reconciled' }, 200],
]) {
  test(`Commercial recovery handles ${name}`, async () => {
    const r = await run({
      action: 'commercial_refund_recover',
      ...options,
    });

    assert.equal(r.status, status);
    assert.ok(!r.events.includes('stripe-read'));
    assert.ok(!r.events.includes('reconcile'));
  });
}

test('Commercial recovery preserves unknown outcome', async () => {
  const r = await run({
    action: 'commercial_refund_recover',
    unknown: true,
  });

  assert.equal(r.status, 202);
  assert.equal(r.body.recovery_required, true);
});

test('Prepared commercial cancellation works while disabled', async () => {
  const r = await run({
    action: 'commercial_refund_cancel',
    status: 'prepared',
    enabled: false,
  });

  assert.equal(r.status, 200);
  assert.equal(r.body.execution_status, 'failed');
  assert.deepEqual(r.events, ['audit', 'cancel', 'audit']);
});

for (const status of [
  'submitting', 'pending', 'outcome_unknown',
  'reconciliation_required', 'reconciled', 'failed',
]) {
  test(`Commercial cancellation rejects ${status}`, async () => {
    const r = await run({
      action: 'commercial_refund_cancel',
      status,
    });

    assert.equal(r.status, 409);
    assert.ok(!r.events.includes('cancel'));
  });
}

test('Commercial cancellation requires audit', async () => {
  const r = await run({
    action: 'commercial_refund_cancel',
    status: 'prepared',
    auditFailure: true,
  });

  assert.equal(r.status, 503);
  assert.ok(!r.events.includes('cancel'));
});

test('Commercial cancellation loses concurrent claim safely', async () => {
  const r = await run({
    action: 'commercial_refund_cancel',
    status: 'prepared',
    cancelRace: true,
  });

  assert.equal(r.status, 503);
  assert.equal(r.body.recovery_required, true);
});

test('Commercial execution history is read-only and disabled', async () => {
  const r = await run({
    action: 'commercial_refund_executions',
    enabled: false,
  });

  assert.equal(r.status, 200);
  assert.equal(r.body.execution_enabled, false);
  assert.equal(r.body.unresolved, null);
  assert.deepEqual(r.body.history, []);
  assert.deepEqual(r.events, []);
});

test('Commercial execution history rejects conflicting active rows', async () => {
  const r = await run({
    action: 'commercial_refund_executions',
    activeRows: [{}, {}],
  });

  assert.equal(r.status, 503);
  assert.deepEqual(r.events, []);
});
