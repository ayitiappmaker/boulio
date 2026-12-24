const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require(process.cwd() + '/node_modules/typescript');

const orderId = '11111111-1111-4111-8111-111111111111';
const adminId = '66666666-6666-4666-8666-666666666666';
const requestId = '77777777-7777-4777-8777-777777777777';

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

  const order = {
    id: orderId,
    user_id: adminId,
    status: 'paid',
    payment_status: 'paid',
    supplier_status: 'failed',
    supplier_reference: 'synthetic-reference',
    total_usd: 5.99,
    refunded_amount_usd: 0,
    stripe_payment_intent_id: 'pi_synthetic',
  };

  const execution = {
    request_id: requestId,
    order_id: orderId,
    stripe_environment: options.environment ?? 'test',
    stripe_payment_intent_id: 'pi_synthetic',
    stripe_refund_id: null,
    amount_cents: 200,
    execution_status: options.status ?? 'prepared',
  };

  vm.runInNewContext(code, {
    exports: {},
    require: name => {
      if (name.includes('stripeRefundExecution')) {
        return {
          parseRefundEnvironment: value =>
            value === 'false' ? 'test' : null,

          recoverStripeRefund: async () => {
            events.push('stripe-read');

            return options.unknown
              ? {
                  outcome: 'outcome_unknown',
                  code: 'REFUND_NOT_LOCATED',
                }
              : {
                  outcome: 'succeeded',
                  stripeRefundId: 're_synthetic',
                  paymentIntentId: 'pi_synthetic',
                  amountCents: 200,
                  currency: 'usd',
                };
          },

          verifyStripeRefundPayment: async input => {
            events.push('payment-verify');

            assert.equal(input.paymentIntentId, 'pi_synthetic');
            assert.equal(input.refundAmountCents, 200);
            assert.equal(input.orderTotalCents, 599);
            assert.equal(input.environment, 'test');

            return options.invalidPayment
              ? { ok: false, code: 'PAYMENT_MISMATCH' }
              : {
                  ok: true,
                  paymentIntentId: 'pi_synthetic',
                  chargeId: 'ch_synthetic',
                };
          },

          submitStripeRefund: async input => {
            events.push('stripe-submit');
            assert.equal(input.submissionAuthorized, true);
            assert.equal(input.requestId, requestId);
            assert.equal(input.orderId, orderId);
            assert.equal(input.amountCents, 200);
            assert.equal(input.environment, 'test');
            assert.equal(
              input.idempotencyKey,
              'boulio-topup-refund-' + requestId
            );

            if (options.submissionUnknown) {
              return {
                outcome: 'outcome_unknown',
                code: 'SYNTHETIC_TIMEOUT',
              };
            }

            return {
              outcome: options.submissionOutcome ?? 'succeeded',
              stripeRefundId: 're_synthetic',
              paymentIntentId: 'pi_synthetic',
              amountCents: 200,
              currency: 'usd',
            };
          },
        };
      }

      return {};
    },

    Deno: {
      serve: h => handler = h,
      env: {
        get: key => ({
          SUPABASE_URL: 'http://mock.local',
          SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service',
          FULFILLMENT_ADMIN_SECRET: 'synthetic-secret',
          FULFILLMENT_ADMIN_EMAILS: 'admin@example.com',
          STRIPE_EXPECTED_LIVEMODE: 'false',
          STRIPE_SECRET_KEY: 'sk_test_synthetic',
          BOULIO_ADMIN_REFUND_EXECUTION_ENABLED:
            options.enabled ? 'enabled' : 'disabled',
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

      if (url.includes('/topup_refund_executions?')) {
        events.push('lookup');
        return Response.json([execution]);
      }

      if (url.includes('/topup_orders?')) {
        return Response.json([order]);
      }

      if (url.includes('/fulfillment_action_logs')) {
        events.push('audit');

        return new Response(null, {
          status: options.auditFailure ? 503 : 201,
        });
      }

      if (url.endsWith('/rpc/prepare_topup_refund_execution')) {
        events.push('prepare');

        const params = JSON.parse(opts.body);
        assert.equal(params.p_request_id, requestId);
        assert.equal(params.p_order_id, orderId);
        assert.equal(params.p_admin_user_id, adminId);
        assert.equal(params.p_amount_cents, 200);

        return Response.json({
          result: options.prepareResult ?? 'prepared',
        });
      }

      if (url.endsWith('/rpc/claim_topup_refund_submission')) {
        events.push('claim');

        if (options.claimUnavailable) {
          return new Response(null, { status: 503 });
        }

        return Response.json({
          result: options.claimDenied
            ? 'submission_not_permitted' : 'claimed',
          submission_authorized: !options.claimDenied,
          request_id: requestId,
          order_id: orderId,
          payment_intent_id: 'pi_synthetic',
          stripe_environment: 'test',
          amount_cents: options.claimMismatch ? 201 : 200,
          idempotency_key: 'boulio-topup-refund-' + requestId,
        });
      }

      if (url.endsWith('/rpc/cancel_prepared_topup_refund')) {
        events.push('cancel');

        return Response.json({
          result: options.cancelRace
            ? 'cancellation_not_permitted'
            : 'canceled_before_submission',
          request_id: requestId,
          order_id: orderId,
          execution_status: 'failed',
        });
      }

      if (url.endsWith('/rpc/record_topup_refund_execution_outcome')) {
        events.push('reconcile');

        if (options.persistenceFailure) {
          return new Response(null, { status: 503 });
        }

        const params = JSON.parse(opts.body);

        if (options.submissionUnknown) {
          assert.equal(params.p_outcome, 'outcome_unknown');
          assert.equal(params.p_stripe_refund_id, null);
        }

        return Response.json({
          result: options.persistedResult ?? 'reconciled',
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
    headers: {
      Authorization: 'Bearer synthetic-token',
    },
    body: JSON.stringify({
      action: options.action ?? 'cancel_refund',
      target_type: 'topup_order',
      target_id: orderId,
      request_id: requestId,
      refund_amount_cents: 200,
      refund_reason: options.reason ?? 'Synthetic refund cancellation',
      confirmation: options.confirmation ?? 'CANCEL_REFUND',
    }),
  }));

  const submissions = events.filter(
    event => event === 'stripe-submit'
  ).length;

  assert.ok(submissions <= 1);

  if (options.action !== 'execute_refund') {
    assert.equal(submissions, 0);
  }

  return {
    status: response.status,
    body: await response.json(),
    events,
  };
}

test('Prepared refund cancellation succeeds', async () => {
  const result = await run();
  assert.equal(result.status, 200);
  assert.deepEqual(
    result.events,
    ['lookup', 'audit', 'cancel', 'audit']
  );
});

for (const status of [
  'submitting',
  'pending',
  'outcome_unknown',
  'reconciliation_required',
  'reconciled',
  'failed',
]) {
  test('Cancellation denied: ' + status, async () => {
    const result = await run({ status });
    assert.equal(result.status, 409);
    assert.ok(!result.events.includes('cancel'));
  });
}

test('Cancellation requires explicit confirmation', async () => {
  const result = await run({ confirmation: 'WRONG' });
  assert.equal(result.status, 400);
  assert.ok(!result.events.includes('cancel'));
});

test('Cancellation requires a valid reason', async () => {
  const result = await run({ reason: 'abc' });
  assert.equal(result.status, 400);
  assert.ok(!result.events.includes('cancel'));
});

test('Cancellation audit failure prevents mutation', async () => {
  const result = await run({ auditFailure: true });
  assert.equal(result.status, 503);
  assert.ok(!result.events.includes('cancel'));
});

test('Concurrent submission prevents cancellation', async () => {
  const result = await run({ cancelRace: true });
  assert.equal(result.status, 409);
});

test('Nonadministrator cannot cancel', async () => {
  const result = await run({ email: 'other@example.com' });
  assert.equal(result.status, 403);
  assert.equal(result.events.length, 0);
});

test('Cross-environment cancellation denied', async () => {
  const result = await run({ environment: 'live' });
  assert.equal(result.status, 409);
  assert.ok(!result.events.includes('cancel'));
});

test('Disabled execution prevents new refund', async () => {
  const result = await run({
    action: 'execute_refund',
    confirmation: 'EXECUTE_REFUND',
  });
  assert.equal(result.status, 403);
  assert.equal(result.events.length, 0);
});

test('Recovery reconciles verified existing refund', async () => {
  const result = await run({
    action: 'recover_refund',
    status: 'outcome_unknown',
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.events, [
    'lookup', 'audit', 'stripe-read', 'reconcile', 'audit',
  ]);
});

test('Recovery audit failure prevents Stripe lookup', async () => {
  const result = await run({
    action: 'recover_refund',
    status: 'pending',
    auditFailure: true,
  });
  assert.equal(result.status, 503);
  assert.ok(!result.events.includes('stripe-read'));
});

test('Missing refund remains unresolved', async () => {
  const result = await run({
    action: 'recover_refund',
    status: 'outcome_unknown',
    unknown: true,
  });
  assert.equal(result.status, 202);
  assert.equal(result.body.recovery_required, true);
  assert.ok(!result.events.includes('reconcile'));
});

test('Terminal recovery does not contact Stripe', async () => {
  const result = await run({
    action: 'recover_refund',
    status: 'reconciled',
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.events, ['lookup']);
});

test('Prepared refund cannot enter recovery', async () => {
  const result = await run({
    action: 'recover_refund',
    status: 'prepared',
  });
  assert.equal(result.status, 409);
  assert.ok(!result.events.includes('stripe-read'));
});

async function execute(options = {}) {
  return run({
    action: 'execute_refund',
    confirmation: 'EXECUTE_REFUND',
    enabled: true,
    ...options,
  });
}

test('Authorized execution submits and reconciles exactly once', async () => {
  const result = await execute();

  assert.equal(result.status, 200);
  assert.equal(result.body.execution_status, 'reconciled');
  assert.equal(result.body.recovery_required, false);

  assert.deepEqual(result.events, [
    'payment-verify', 'audit', 'prepare', 'claim',
    'stripe-submit', 'reconcile', 'audit',
  ]);
});

test('Execution requires explicit confirmation', async () => {
  const result = await execute({ confirmation: 'WRONG' });
  assert.equal(result.status, 400);
  assert.equal(result.events.length, 0);
});

test('Invalid payment prevents refund preparation', async () => {
  const result = await execute({ invalidPayment: true });
  assert.equal(result.status, 409);
  assert.deepEqual(result.events, ['payment-verify']);
});

test('Mandatory audit failure prevents submission', async () => {
  const result = await execute({ auditFailure: true });
  assert.equal(result.status, 503);
  assert.deepEqual(result.events, ['payment-verify', 'audit']);
});

test('Unresolved existing refund prevents new submission', async () => {
  const result = await execute({
    prepareResult: 'refund_execution_unresolved',
  });

  assert.equal(result.status, 409);
  assert.ok(!result.events.includes('claim'));
  assert.ok(!result.events.includes('stripe-submit'));
});

test('Repeated request cannot claim another submission', async () => {
  const result = await execute({
    prepareResult: 'idempotent_replay',
    claimDenied: true,
  });

  assert.equal(result.status, 409);
  assert.ok(!result.events.includes('stripe-submit'));
});

test('Uncertain claim prevents submission', async () => {
  const result = await execute({ claimUnavailable: true });

  assert.equal(result.status, 503);
  assert.equal(result.body.recovery_required, true);
  assert.ok(!result.events.includes('stripe-submit'));
});

test('Mismatched claim evidence prevents submission', async () => {
  const result = await execute({ claimMismatch: true });

  assert.equal(result.status, 503);
  assert.equal(result.body.recovery_required, true);
  assert.ok(!result.events.includes('stripe-submit'));
});

test('Uncertain Stripe outcome requires recovery', async () => {
  const result = await execute({
    submissionUnknown: true,
    persistedResult: 'recovery_required',
  });

  assert.equal(result.status, 202);
  assert.equal(result.body.recovery_required, true);
  assert.equal(result.body.stripe_refund_id, null);
});

test('Persistence failure requires recovery without resubmission', async () => {
  const result = await execute({ persistenceFailure: true });

  assert.equal(result.status, 503);
  assert.equal(result.body.recovery_required, true);
  assert.equal(
    result.events.filter(e => e === 'stripe-submit').length,
    1
  );
});

test('Pending Stripe refund requires recovery', async () => {
  const result = await execute({
    submissionOutcome: 'pending',
    persistedResult: 'pending',
  });

  assert.equal(result.status, 202);
  assert.equal(result.body.recovery_required, true);
});

test('Verified failed refund is terminal', async () => {
  const result = await execute({
    submissionOutcome: 'failed',
    persistedResult: 'failed',
  });

  assert.equal(result.status, 409);
  assert.equal(result.body.execution_status, 'failed');
  assert.equal(result.body.recovery_required, false);
});

test('Nonadministrator cannot execute refunds', async () => {
  const result = await execute({
    email: 'other@example.com',
  });

  assert.equal(result.status, 403);
  assert.equal(result.events.length, 0);
});
