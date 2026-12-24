import { fetchDtoneBalance } from '../_shared/dtoneBalance.ts';

// Supabase Edge Function: admin-fulfillment-action
//
// Internal admin-only wrapper for top-up fulfillment operations.
// Required environment variables:
// - SUPABASE_URL
// - SUPABASE_SERVICE_ROLE_KEY
// - FULFILLMENT_ADMIN_SECRET
// - FULFILLMENT_ADMIN_EMAILS
// - FULFILLMENT_ADMIN_USER_IDS
// - BOULIO_AUTO_FULFILLMENT
//
// This function verifies the signed-in Supabase user, checks their email
// against the admin allowlist, and then either:
// - lists recent top-up orders for the admin screen,
// - lists recent fulfillment audit rows, or
// - forwards a manual fulfillment action to fulfill-topup with the server-side
//   admin secret attached and records a server-side audit row.
// - forwards one explicit automatic action when BOULIO_AUTO_FULFILLMENT=enabled.
//
// The browser never receives DT One credentials or the fulfillment secret.

import { isAutoFulfillmentEnabled } from '../_shared/autoFulfillment.ts';
import {
  fetchStripeRefundById,
  verifyExistingStripeRefundForReconcile,
} from '../_shared/manualRefundReconciliation.ts';


import {
  executePreparedCommercialSale,
  type PreparedCommercialSale,
} from '../_shared/commercialSaleExecution.ts';
import {
  submitCommercialDtone,
  lookupCommercialDtone,
} from '../_shared/commercialDtoneClient.ts';
import {
  getCommercialDtoneConfig,
} from '../_shared/commercialDtoneConfig.ts';
import {
  interpretSupplierLookup,
} from '../_shared/supplierRecovery.ts';
import {
  interpretCommercialSupplierOutcome,
} from '../_shared/commercialSupplierOutcome.ts';

import {
  parseRefundEnvironment,
  verifyStripeRefundPayment,
  submitStripeRefund,
  recoverStripeRefund,
} from '../_shared/stripeRefundExecution.ts';

type AdminAction =
  | 'supplier_balance'
  | 'list'
  | 'list_logs'
  | 'dry_run'
  | 'live_manual'
  | 'check_status'
  | 'automatic'
  | 'reconcile_refund'
  | 'execute_refund'
  | 'recover_refund'
  | 'list_refund_executions' | 'cancel_refund'
  | 'commercial_overview'
  | 'commercial_accounts'
  | 'commercial_account_detail'
  | 'commercial_unresolved'
  | 'commercial_recover'
  | 'commercial_reprocess'
  | 'commercial_refund_queue'
  | 'commercial_refund_decide'
  | 'commercial_refund_execute'
  | 'commercial_refund_recover'
  | 'commercial_refund_cancel'
  | 'commercial_refund_executions'
  | 'commercial_controls'
  | 'commercial_shutdown'
  | 'commercial_pricing'
  | 'commercial_set_wholesale_markup'
  | 'commercial_remove_wholesale_override';

type AdminFulfillmentRequest = {
  action?: AdminAction;
  target_type?: 'topup_order';
  target_id?: string;
  stripe_refund_id?: string;
  refund_amount_cents?: number;
  refund_reason?: string;
  search?: string;
  page?: number;
  account_id?: string;
  transaction_id?: string;
  reprocessing_reason?: string;
  request_id?: string;
  execution_id?: string;
  decision?: 'approved' | 'rejected';
  decision_note?: string;
  capability?: string;
  shutdown_reason?: string;
  confirmation?: string;
  supplier_environment?: string;
  supplier_product_id?: string | null;
  markup?: number;
};

type SupabaseUser = {
  id: string;
  email?: string | null;
};

type TopUpOrderRow = {
  id: string;
  created_at: string;
  carrier: string;
  product_name: string;
  recipient_phone: string;
  total_usd: number | string;
  payment_status: string;
  status: string;
  supplier_status: string | null;
  supplier_reference: string | null;
  product_id: string | null;
  refunded_amount_usd?: number | string | null;
  refund_conflict?: string | null;
};

type FulfillmentActionLogRow = {
  id: string;
  created_at: string;
  admin_user_id: string | null;
  admin_email: string | null;
  action: string;
  target_type: string;
  target_id: string;
  order_status_before: string | null;
  supplier_status_before: string | null;
  order_status_after: string | null;
  supplier_status_after: string | null;
  ok: boolean | null;
  response_code: string | null;
  response_message: string | null;
  supplier_reference: string | null;
  dtone_transaction_id: string | null;
  safe_response: Record<string, unknown> | null;
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const JSON_HEADERS = {
  'Content-Type': 'application/json',
};

const ADMIN_ACCESS_DENIED = {
  ok: false,
  code: 'ADMIN_ACCESS_DENIED',
  message: 'You do not have access to this page.',
} as const;

Deno.serve(async (req) => {
  try {
    if (req.method === 'OPTIONS') {
      return jsonResponse(200, { ok: true }, corsHeaders);
    }

    if (req.method !== 'POST') {
      return jsonResponse(405, ADMIN_ACCESS_DENIED, corsHeaders);
    }

    const baseUrl = Deno.env.get('SUPABASE_URL')?.trim().replace(/\/$/, '');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
    const fulfillmentAdminSecret = Deno.env.get('FULFILLMENT_ADMIN_SECRET')?.trim();
    const adminEmails = parseAdminEmails(Deno.env.get('FULFILLMENT_ADMIN_EMAILS'));
    const adminUserIds = parseAdminUserIds(Deno.env.get('FULFILLMENT_ADMIN_USER_IDS'));

    if (!baseUrl || !serviceRoleKey || !fulfillmentAdminSecret || (adminEmails.length === 0 && adminUserIds.length === 0)) {
      return jsonResponse(
        500,
        {
          ok: false,
          code: 'ADMIN_FULFILLMENT_NOT_CONFIGURED',
          message: 'Admin fulfillment is not configured.',
        },
        corsHeaders,
      );
    }

    const authorization = req.headers.get('authorization');
    const accessToken = getBearerToken(authorization);
    if (!accessToken) {
      return jsonResponse(401, ADMIN_ACCESS_DENIED, corsHeaders);
    }

    console.error('ADMIN_STAGE_AUTH_USER');
    const adminUser = await fetchVerifiedAdminUser(baseUrl, serviceRoleKey, accessToken);
    if (!adminUser) {
      return jsonResponse(401, ADMIN_ACCESS_DENIED, corsHeaders);
    }

    if (!isAdminAllowed(adminUser, adminEmails, adminUserIds)) {
      return jsonResponse(403, ADMIN_ACCESS_DENIED, corsHeaders);
    }

    console.error('ADMIN_STAGE_PARSE_BODY');
    const body = (await req.json().catch(() => null)) as AdminFulfillmentRequest | null;
    const action = body?.action;

    if (!action) {
      return jsonResponse(
        400,
        {
          ok: false,
          code: 'INVALID_REQUEST',
          message: 'Action is required.',
        },
        corsHeaders,
      );
    }

    if (
      action === 'commercial_set_wholesale_markup' ||
      action === 'commercial_remove_wholesale_override'
    ) {
      return await handleCommercialPricingMutation(
        baseUrl, serviceRoleKey, adminUser, body
      );
    }

    if (action === 'supplier_balance') {
      try {
        const data = await fetchDtoneBalance();
        return jsonResponse(
          200, { ok: true, ...data }, corsHeaders
        );
      } catch {
        return jsonResponse(
          503,
          {
            ok: false,
            code: 'SUPPLIER_BALANCE_UNAVAILABLE',
            message: 'Supplier balance is unavailable.',
          },
          corsHeaders,
        );
      }
    }

    if (action === 'commercial_shutdown') {
      return await handleCommercialShutdown(baseUrl, serviceRoleKey, adminUser, body);
    }

    if (
      action === 'commercial_refund_execute' ||
      action === 'commercial_refund_recover' ||
      action === 'commercial_refund_cancel' ||
      action === 'commercial_refund_executions'
    ) {
      return await handleCommercialRefundExecution(
        baseUrl, serviceRoleKey, adminUser, body
      );
    }

    if (action === 'commercial_refund_decide') {
      return await handleCommercialRefundDecision(baseUrl, serviceRoleKey, adminUser, body);
    }

    if (action === 'commercial_reprocess') {
      return await handleCommercialReprocessing(
        baseUrl, serviceRoleKey, adminUser, body
      );
    }

    if (action === 'commercial_recover') {
      return await handleCommercialRecovery(baseUrl, serviceRoleKey, fulfillmentAdminSecret, adminUser, body?.transaction_id);
    }

    if (typeof action === 'string' && action.startsWith('commercial_')) {
      try {
        const data = await fetchCommercialAdminData(baseUrl, serviceRoleKey, body!);
        return jsonResponse(200, { ok: true, ...data }, corsHeaders);
      } catch {
        return jsonResponse(503, { ok: false, code: 'COMMERCIAL_ADMIN_UNAVAILABLE' }, corsHeaders);
      }
    }

    if (action === 'list') {
      const orders = await fetchRecentTopUpOrders(baseUrl, serviceRoleKey);
      return jsonResponse(
        200,
        {
          ok: true,
          action: 'list',
          message: 'Recent top-up orders loaded.',
          orders,
        },
        corsHeaders,
      );
    }

    if (action === 'list_logs') {
      const logs = await fetchRecentFulfillmentLogs(baseUrl, serviceRoleKey);
      return jsonResponse(
        200,
        {
          ok: true,
          action: 'list_logs',
          message: 'Recent fulfillment audit rows loaded.',
          logs,
        },
        corsHeaders,
      );
    }

    if (action === 'list_refund_executions') {
      return await handleListRefundExecutions({
        baseUrl,
        serviceRoleKey,
        body,
        corsHeaders,
      });
    }

    if (action === 'cancel_refund') {
      return await handleCancelRefundAction({
        baseUrl,
        serviceRoleKey,
        adminUser,
        body,
        corsHeaders,
      });
    }

    if (action === 'recover_refund') {
      return await handleRecoverRefundAction({
        baseUrl,
        serviceRoleKey,
        adminUser,
        body,
        corsHeaders,
      });
    }

    if (action === 'execute_refund') {
      return await handleExecuteRefundAction({
        baseUrl,
        serviceRoleKey,
        adminUser,
        body,
        corsHeaders,
      });
    }

    if (action === 'reconcile_refund') {
      return await handleReconcileRefundAction({
        baseUrl,
        serviceRoleKey,
        adminUser,
        body,
        corsHeaders,
      });
    }

    if (!isManualFulfillmentAction(action)) {
      return jsonResponse(
        400,
        {
          ok: false,
          code: 'INVALID_REQUEST',
          message: 'Action must be dry_run, live_manual, check_status, automatic, or reconcile_refund.',
        },
        corsHeaders,
      );
    }

    if (body?.target_type !== 'topup_order' || !body?.target_id?.trim()) {
      return jsonResponse(
        400,
        {
          ok: false,
          code: 'INVALID_REQUEST',
          message: 'target_type must be topup_order and target_id is required.',
        },
        corsHeaders,
      );
    }

    const targetId = body.target_id.trim();
    const forwardPayload = {
      target_type: 'topup_order' as const,
      target_id: targetId,
      mode: action,
    };

    if (action === 'automatic' && !isAutoFulfillmentEnabled(Deno.env.get('BOULIO_AUTO_FULFILLMENT'))) {
      return jsonResponse(
        409,
        {
          ok: false,
          code: 'AUTOMATION_DISABLED',
          message: 'Automatic fulfillment is disabled.',
        },
        corsHeaders,
      );
    }

    const orderBefore = await fetchTopUpOrderById(baseUrl, serviceRoleKey, targetId);

    let recoveryAuthorizedReference: string | null = null;

    if (
      action === 'live_manual' &&
      orderBefore?.supplier_reference?.trim() &&
      ['failed', 'pending'].includes(
        orderBefore.supplier_status ?? ''
      )
    ) {
      const reason =
        typeof body?.reprocessing_reason === 'string'
          ? body.reprocessing_reason.trim()
          : '';

      if (reason.length < 5 || reason.length > 500) {
        return jsonResponse(400, {
          ok: false,
          code: 'INVALID_REPROCESSING_REASON',
          message: 'A reprocessing reason of 5–500 characters is required.',
        }, corsHeaders);
      }

      const started = await insertFulfillmentActionLog(
        baseUrl,
        serviceRoleKey,
        {
          adminUserId: adminUser.id,
          adminEmail: adminUser.email,
          action: 'live_manual',
          targetType: 'topup_order',
          targetId,
          orderBefore,
          orderAfter: orderBefore,
          response: {
            ok: true,
            code: 'CONSUMER_REPROCESSING_REQUESTED',
            reprocessing_reason: reason,
          },
        },
      );

      if (!started.ok) {
        return jsonResponse(503, {
          ok: false,
          code: 'REPROCESSING_AUDIT_UNAVAILABLE',
          message: 'Recovery audit could not be saved. No purchase was submitted.',
        }, corsHeaders);
      }

      recoveryAuthorizedReference =
        orderBefore.supplier_reference.trim();
    }

    console.error('ADMIN_STAGE_FORWARD');
    try {
      const forwardedResponse = await fetch(`${baseUrl}/functions/v1/fulfill-topup`, {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'x-fulfillment-admin-secret': fulfillmentAdminSecret,
        },
        body: JSON.stringify({
            ...forwardPayload,
            recovery_authorized_reference:
              recoveryAuthorizedReference,
          }),
      });

      console.error('ADMIN_STAGE_PARSE_FORWARD');
      const rawText = await forwardedResponse.text();
      const forwardedBody = parseJsonRecord(rawText);
      if (!forwardedBody) {
        await insertFulfillmentActionLog(baseUrl, serviceRoleKey, {
          adminUserId: adminUser.id,
          adminEmail: adminUser.email,
          action,
          targetType: 'topup_order',
          targetId,
          orderBefore,
          orderAfter: orderBefore,
          response: {
            ok: false,
            code: 'ADMIN_FORWARD_INVALID_RESPONSE',
            message: 'Fulfillment service returned an invalid response.',
          },
        });

        return jsonResponse(
          502,
          {
            ok: false,
            code: 'ADMIN_FORWARD_INVALID_RESPONSE',
            message: 'Fulfillment service returned an invalid response.',
          },
          corsHeaders,
        );
      }

      const orderAfter = await fetchTopUpOrderById(baseUrl, serviceRoleKey, targetId);
      await insertFulfillmentActionLog(baseUrl, serviceRoleKey, {
        adminUserId: adminUser.id,
        adminEmail: adminUser.email,
        action,
        targetType: 'topup_order',
        targetId,
        orderBefore,
        orderAfter,
        response: forwardedBody,
      });

      return jsonResponse(forwardedResponse.status, forwardedBody, corsHeaders);
    } catch (error) {
      const failureResponse = {
        ok: false,
        code: 'ADMIN_FORWARD_REQUEST_FAILED',
        message: 'Fulfillment service request failed.',
        error_message: truncateSafe(getSafeErrorMessage(error), 240),
      };

      await insertFulfillmentActionLog(baseUrl, serviceRoleKey, {
        adminUserId: adminUser.id,
        adminEmail: adminUser.email,
        action,
        targetType: 'topup_order',
        targetId,
        orderBefore,
        orderAfter: orderBefore,
        response: failureResponse,
      });

      console.error('ADMIN_STAGE_FORWARD');
      return jsonResponse(502, failureResponse, corsHeaders);
    }
  } catch (error) {
    console.error('ADMIN_STAGE_FORWARD');
    return jsonResponse(
      500,
      {
        ok: false,
        code: 'ADMIN_INTERNAL_ERROR',
        message: 'Admin fulfillment action failed.',
        error_message: truncateSafe(getSafeErrorMessage(error), 240),
      },
      corsHeaders,
    );
  }
});

async function handleReconcileRefundAction(input: {
  baseUrl: string;
  serviceRoleKey: string;
  adminUser: SupabaseUser;
  body: AdminFulfillmentRequest | null;
  corsHeaders: Record<string, string>;
}) {
  const orderId = input.body?.target_id?.trim() ?? '';
  const stripeRefundId = input.body?.stripe_refund_id?.trim() ?? '';
  if (input.body?.target_type !== 'topup_order' || !orderId || !stripeRefundId) {
    return jsonResponse(
      400,
      {
        ok: false,
        code: 'INVALID_REQUEST',
        message: 'reconcile_refund requires target_type=topup_order, target_id, and stripe_refund_id.',
      },
      input.corsHeaders,
    );
  }

  const stripeSecretKey = Deno.env.get('STRIPE_SECRET_KEY')?.trim();
  if (!stripeSecretKey) {
    return jsonResponse(
      500,
      {
        ok: false,
        code: 'STRIPE_NOT_CONFIGURED',
        message: 'Stripe secret key is required for read-only refund verification.',
      },
      input.corsHeaders,
    );
  }

  const order = await fetchTopUpOrderForRefundReconcile(input.baseUrl, input.serviceRoleKey, orderId);
  if (!order) {
    return jsonResponse(
      404,
      { ok: false, code: 'ORDER_NOT_FOUND', message: 'Top-up order not found.' },
      input.corsHeaders,
    );
  }

  const fetched = await fetchStripeRefundById({
    stripeSecretKey,
    refundId: stripeRefundId,
  });
  if (!fetched.ok) {
    return jsonResponse(
      fetched.code === 'STRIPE_REFUND_NOT_FOUND' ? 404 : 502,
      {
        ok: false,
        code: fetched.code,
        message: 'Unable to verify the existing Stripe refund (read-only). No refund was created.',
      },
      input.corsHeaders,
    );
  }

  const actor = input.adminUser.email?.trim() || input.adminUser.id;
  const verified = verifyExistingStripeRefundForReconcile({
    orderId: order.id,
    expectedOrderId: orderId,
    orderPaymentIntentId: order.stripe_payment_intent_id,
    orderTotalUsd: Number(order.total_usd),
    stripeRefund: fetched.refund,
    actorAuthorized: true,
    actor,
  });
  if (!verified.ok) {
    return jsonResponse(
      409,
      { ok: false, code: verified.code, message: verified.message },
      input.corsHeaders,
    );
  }

  const rpcResponse = await fetch(`${input.baseUrl}/rest/v1/rpc/reconcile_existing_topup_refund`, {
    method: 'POST',
    headers: buildServiceHeaders(input.serviceRoleKey),
    body: JSON.stringify({
      p_order_id: order.id,
      p_stripe_payment_intent_id: verified.paymentIntentId,
      p_stripe_refund_id: verified.stripeRefundId,
      p_amount_usd: verified.amountUsd,
      p_currency: verified.currency,
      p_actor: verified.actor,
    }),
  });

  if (!rpcResponse.ok) {
    return jsonResponse(
      503,
      {
        ok: false,
        code: 'RECONCILE_RPC_UNAVAILABLE',
        message: 'Refund ledger persistence failed. No Stripe refund was created.',
      },
      input.corsHeaders,
    );
  }

  const rpcBody = (await rpcResponse.json().catch(() => null)) as {
    result?: string;
    refunded_amount_usd?: number;
    payment_status?: string;
    refund_conflict?: string | null;
  } | null;

  if (!rpcBody?.result) {
    return jsonResponse(
      503,
      {
        ok: false,
        code: 'RECONCILE_RPC_MALFORMED',
        message: 'Refund ledger returned a malformed response. No Stripe refund was created.',
      },
      input.corsHeaders,
    );
  }

  await insertFulfillmentActionLog(input.baseUrl, input.serviceRoleKey, {
    adminUserId: input.adminUser.id,
    adminEmail: input.adminUser.email,
    action: 'reconcile_refund',
    targetType: 'topup_order',
    targetId: order.id,
    orderBefore: order,
    orderAfter: await fetchTopUpOrderById(input.baseUrl, input.serviceRoleKey, order.id),
    response: {
      ok: rpcBody.result === 'applied' || rpcBody.result === 'idempotent_replay',
      code: rpcBody.result.toUpperCase(),
      message: 'Existing Stripe refund recorded after read-only verification.',
      refunded_amount_usd: rpcBody.refunded_amount_usd ?? null,
      payment_status: rpcBody.payment_status ?? null,
      stripe_refund_id: verified.stripeRefundId,
      actor: verified.actor,
    },
  });

  if (rpcBody.result !== 'applied' && rpcBody.result !== 'idempotent_replay') {
    return jsonResponse(
      409,
      {
        ok: false,
        code: rpcBody.result.toUpperCase(),
        message: 'Verified Stripe refund was not applied to the ledger.',
        refunded_amount_usd: rpcBody.refunded_amount_usd ?? null,
        payment_status: rpcBody.payment_status ?? null,
      },
      input.corsHeaders,
    );
  }

  return jsonResponse(
    200,
    {
      ok: true,
      action: 'reconcile_refund',
      code: rpcBody.result === 'idempotent_replay' ? 'IDEMPOTENT_REPLAY' : 'APPLIED',
      message: 'Existing Stripe refund reconciled after server-side verification. No Stripe refund was created.',
      order_id: order.id,
      stripe_refund_id: verified.stripeRefundId,
      refunded_amount_usd: rpcBody.refunded_amount_usd ?? null,
      payment_status: rpcBody.payment_status ?? null,
      refund_conflict: rpcBody.refund_conflict ?? null,
      actor: verified.actor,
    },
    input.corsHeaders,
  );
}




async function handleCancelRefundAction(input: {
  baseUrl: string;
  serviceRoleKey: string;
  adminUser: SupabaseUser;
  body: AdminFulfillmentRequest | null;
  corsHeaders: Record<string, string>;
}) {
  const respond = (
    status: number,
    code: string,
    extra: Record<string, unknown> = {}
  ) => jsonResponse(
    status,
    {
      ok: status >= 200 && status < 300,
      action: 'cancel_refund',
      code,
      ...extra,
    },
    input.corsHeaders,
  );

  const body = input.body;

  const requestId = typeof body?.request_id === 'string'
    ? body.request_id.trim() : '';

  const orderId = typeof body?.target_id === 'string'
    ? body.target_id.trim() : '';

  const reason = typeof body?.refund_reason === 'string'
    ? body.refund_reason.trim() : '';

  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    body?.target_type !== 'topup_order'
    || !uuidPattern.test(requestId)
    || !uuidPattern.test(orderId)
    || body.confirmation !== 'CANCEL_REFUND'
    || reason.length < 5
    || reason.length > 500
  ) {
    return respond(400, 'INVALID_CANCELLATION_REQUEST');
  }

  const environment = parseRefundEnvironment(
    Deno.env.get('STRIPE_EXPECTED_LIVEMODE')
  );

  if (!environment) {
    return respond(503, 'STRIPE_ENVIRONMENT_NOT_CONFIGURED');
  }

  try {
    const lookup = await fetch(
      `${input.baseUrl}/rest/v1/topup_refund_executions`
        + `?request_id=eq.${encodeURIComponent(requestId)}`
        + `&order_id=eq.${encodeURIComponent(orderId)}`
        + '&select=request_id,order_id,stripe_environment,'
        + 'execution_status,stripe_refund_id&limit=1',
      {
        headers: buildServiceHeaders(input.serviceRoleKey),
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!lookup.ok) {
      return respond(503, 'REFUND_EXECUTION_LOOKUP_FAILED');
    }

    const rows = await lookup.json();
    const execution = Array.isArray(rows) ? rows[0] : null;

    if (
      !execution
      || execution.request_id !== requestId
      || execution.order_id !== orderId
    ) {
      return respond(404, 'REFUND_EXECUTION_NOT_FOUND');
    }

    if (execution.stripe_environment !== environment) {
      return respond(409, 'ENVIRONMENT_MISMATCH');
    }

    if (
      execution.execution_status !== 'prepared'
      || execution.stripe_refund_id !== null
    ) {
      return respond(409, 'CANCELLATION_NOT_PERMITTED', {
        execution_status: execution.execution_status,
      });
    }

    const order = await fetchTopUpOrderById(
      input.baseUrl,
      input.serviceRoleKey,
      orderId
    );

    if (!order) {
      return respond(503, 'ORDER_LOOKUP_UNAVAILABLE');
    }

    const audit = await insertFulfillmentActionLog(
      input.baseUrl,
      input.serviceRoleKey,
      {
        adminUserId: input.adminUser.id,
        adminEmail: input.adminUser.email,
        action: 'cancel_refund',
        targetType: 'topup_order',
        targetId: orderId,
        orderBefore: order,
        orderAfter: order,
        response: {
          ok: true,
          code: 'REFUND_CANCELLATION_REQUESTED',
          request_id: requestId,
          cancellation_reason: reason,
          environment,
        },
      }
    );

    if (!audit.ok) {
      return respond(503, 'REFUND_AUDIT_UNAVAILABLE');
    }

    const response = await fetch(
      `${input.baseUrl}/rest/v1/rpc/cancel_prepared_topup_refund`,
      {
        method: 'POST',
        headers: buildServiceHeaders(input.serviceRoleKey),
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          p_request_id: requestId,
          p_admin_user_id: input.adminUser.id,
          p_environment: environment,
        }),
      }
    );

    if (!response.ok) {
      return respond(503, 'CANCELLATION_OUTCOME_UNCERTAIN', {
        request_id: requestId,
      });
    }

    const result = await response.json();

    if (
      result?.result !== 'canceled_before_submission'
      || result.request_id !== requestId
      || result.order_id !== orderId
      || result.execution_status !== 'failed'
    ) {
      return respond(409, 'CANCELLATION_NOT_CONFIRMED', {
        request_id: requestId,
        result: result?.result ?? null,
      });
    }

    const finalAudit = await insertFulfillmentActionLog(
      input.baseUrl,
      input.serviceRoleKey,
      {
        adminUserId: input.adminUser.id,
        adminEmail: input.adminUser.email,
        action: 'cancel_refund',
        targetType: 'topup_order',
        targetId: orderId,
        orderBefore: order,
        orderAfter: order,
        response: {
          ok: true,
          code: 'REFUND_CANCELED_BEFORE_SUBMISSION',
          request_id: requestId,
          cancellation_reason: reason,
        },
      }
    );

    return respond(200, 'REFUND_CANCELED_BEFORE_SUBMISSION', {
      request_id: requestId,
      order_id: orderId,
      execution_status: 'failed',
      audit_warning: !finalAudit.ok,
    });

  } catch {
    return respond(503, 'CANCELLATION_OUTCOME_UNCERTAIN', {
      request_id: requestId,
    });
  }
}

async function handleRecoverRefundAction(input: {
  baseUrl: string;
  serviceRoleKey: string;
  adminUser: SupabaseUser;
  body: AdminFulfillmentRequest | null;
  corsHeaders: Record<string, string>;
}) {
  const respond = (
    status: number,
    code: string,
    extra: Record<string, unknown> = {}
  ) => jsonResponse(
    status,
    {
      ok: status >= 200 && status < 300,
      action: 'recover_refund',
      code,
      ...extra,
    },
    input.corsHeaders,
  );

  const requestId = typeof input.body?.request_id === 'string'
    ? input.body.request_id.trim() : '';

  const orderId = typeof input.body?.target_id === 'string'
    ? input.body.target_id.trim() : '';

  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    input.body?.target_type !== 'topup_order'
    || !uuidPattern.test(requestId)
    || !uuidPattern.test(orderId)
  ) {
    return respond(400, 'INVALID_RECOVERY_REQUEST');
  }

  const environment = parseRefundEnvironment(
    Deno.env.get('STRIPE_EXPECTED_LIVEMODE')
  );

  const stripeSecretKey =
    Deno.env.get('STRIPE_SECRET_KEY')?.trim();

  if (!environment || !stripeSecretKey) {
    return respond(503, 'STRIPE_ENVIRONMENT_NOT_CONFIGURED');
  }

  try {
    const lookup = await fetch(
      `${input.baseUrl}/rest/v1/topup_refund_executions`
        + `?request_id=eq.${encodeURIComponent(requestId)}`
        + `&order_id=eq.${encodeURIComponent(orderId)}`
        + '&select=request_id,order_id,stripe_payment_intent_id,'
        + 'stripe_environment,amount_cents,stripe_refund_id,'
        + 'execution_status&limit=1',
      {
        headers: buildServiceHeaders(input.serviceRoleKey),
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!lookup.ok) {
      return respond(503, 'REFUND_EXECUTION_LOOKUP_FAILED');
    }

    const rows = await lookup.json();

    const execution = Array.isArray(rows) ? rows[0] : null;

    if (
      !execution
      || execution.request_id !== requestId
      || execution.order_id !== orderId
    ) {
      return respond(404, 'REFUND_EXECUTION_NOT_FOUND');
    }

    if (execution.stripe_environment !== environment) {
      return respond(409, 'ENVIRONMENT_MISMATCH');
    }

    if (
      execution.execution_status === 'reconciled'
      || execution.execution_status === 'failed'
    ) {
      return respond(200, 'ALREADY_TERMINAL', {
        request_id: requestId,
        order_id: orderId,
        execution_status: execution.execution_status,
        stripe_refund_id: execution.stripe_refund_id,
        recovery_required: false,
      });
    }

    if (execution.execution_status === 'prepared') {
      return respond(409, 'SUBMISSION_NOT_CLAIMED');
    }

    if (![
      'submitting',
      'pending',
      'outcome_unknown',
      'reconciliation_required',
    ].includes(execution.execution_status)) {
      return respond(409, 'INVALID_EXECUTION_STATUS');
    }

    const amount = Number(execution.amount_cents);

    if (
      !Number.isSafeInteger(amount)
      || amount <= 0
      || typeof execution.stripe_payment_intent_id !== 'string'
    ) {
      return respond(409, 'INVALID_EXECUTION_EVIDENCE');
    }

    const order = await fetchTopUpOrderById(
      input.baseUrl,
      input.serviceRoleKey,
      orderId
    );

    if (!order) {
      return respond(503, 'ORDER_LOOKUP_UNAVAILABLE');
    }

    const audit = await insertFulfillmentActionLog(
      input.baseUrl,
      input.serviceRoleKey,
      {
        adminUserId: input.adminUser.id,
        adminEmail: input.adminUser.email,
        action: 'recover_refund',
        targetType: 'topup_order',
        targetId: orderId,
        orderBefore: order,
        orderAfter: order,
        response: {
          ok: true,
          code: 'REFUND_RECOVERY_REQUESTED',
          request_id: requestId,
          environment,
        },
      }
    );

    if (!audit.ok) {
      return respond(503, 'REFUND_AUDIT_UNAVAILABLE');
    }

    const recovered = await recoverStripeRefund({
      stripeSecretKey,
      requestId,
      orderId,
      paymentIntentId: execution.stripe_payment_intent_id,
      environment,
      amountCents: amount,
      stripeRefundId: execution.stripe_refund_id,
    });

    if (!('stripeRefundId' in recovered)) {
      return respond(202, recovered.code, {
        request_id: requestId,
        order_id: orderId,
        recovery_required: true,
      });
    }

    const persisted = await fetch(
      `${input.baseUrl}/rest/v1/rpc/record_topup_refund_execution_outcome`,
      {
        method: 'POST',
        headers: buildServiceHeaders(input.serviceRoleKey),
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          p_request_id: requestId,
          p_environment: environment,
          p_outcome: recovered.outcome,
          p_stripe_refund_id: recovered.stripeRefundId,
          p_payment_intent_id: recovered.paymentIntentId,
          p_amount_cents: recovered.amountCents,
          p_currency: recovered.currency,
        }),
      }
    );

    if (!persisted.ok) {
      return respond(503, 'REFUND_RECOVERY_PERSISTENCE_FAILED', {
        request_id: requestId,
        recovery_required: true,
      });
    }

    const result = await persisted.json();

    const status = result?.result === 'already_terminal'
      ? result.execution_status
      : result?.result;

    if (![
      'reconciled',
      'failed',
      'pending',
      'reconciliation_required',
    ].includes(status)) {
      return respond(503, 'REFUND_RECOVERY_UNRESOLVED', {
        request_id: requestId,
        recovery_required: true,
      });
    }

    const terminal =
      status === 'reconciled' || status === 'failed';

    const finalAudit = await insertFulfillmentActionLog(
      input.baseUrl,
      input.serviceRoleKey,
      {
        adminUserId: input.adminUser.id,
        adminEmail: input.adminUser.email,
        action: 'recover_refund',
        targetType: 'topup_order',
        targetId: orderId,
        orderBefore: order,
        orderAfter: null,
        response: {
          ok: status === 'reconciled',
          code: String(status).toUpperCase(),
          request_id: requestId,
          stripe_refund_id: recovered.stripeRefundId,
          recovery_required: !terminal,
        },
      }
    );

    return respond(
      terminal ? 200 : 202,
      String(status).toUpperCase(),
      {
        request_id: requestId,
        order_id: orderId,
        execution_status: status,
        stripe_refund_id: recovered.stripeRefundId,
        recovery_required: !terminal,
        audit_warning: !finalAudit.ok,
      }
    );

  } catch {
    return respond(503, 'REFUND_RECOVERY_UNAVAILABLE', {
      request_id: requestId,
      recovery_required: true,
    });
  }
}

async function handleListRefundExecutions(input: {
  baseUrl: string;
  serviceRoleKey: string;
  body: AdminFulfillmentRequest | null;
  corsHeaders: Record<string, string>;
}) {
  const respond = (
    status: number,
    payload: Record<string, unknown>
  ) => jsonResponse(status, {
    ok: status === 200,
    action: 'list_refund_executions',
    ...payload,
  }, input.corsHeaders);

  const orderId = input.body?.target_id?.trim() ?? '';
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    input.body?.target_type !== 'topup_order'
    || !uuidPattern.test(orderId)
  ) {
    return respond(400, { code: 'INVALID_REFUND_ORDER' });
  }

  const environment = parseRefundEnvironment(
    Deno.env.get('STRIPE_EXPECTED_LIVEMODE')
  );

  const fields = [
    'request_id',
    'order_id',
    'stripe_environment',
    'amount_cents',
    'reason',
    'stripe_refund_id',
    'execution_status',
    'created_at',
    'updated_at',
  ].join(',');

  const base =
    `${input.baseUrl}/rest/v1/topup_refund_executions`
    + `?order_id=eq.${encodeURIComponent(orderId)}`
    + `&select=${fields}`
    + '&order=created_at.desc,request_id.desc';

  try {
    const read = async (filter: string) => {
      const response = await fetch(base + filter, {
        headers: buildServiceHeaders(input.serviceRoleKey),
        signal: AbortSignal.timeout(15000),
      });

      if (!response.ok) {
        throw new Error('Refund history unavailable');
      }

      const rows = await response.json();

      if (!Array.isArray(rows)) {
        throw new Error('Invalid refund history');
      }

      return rows;
    };

    const [unresolved, history] = await Promise.all([
      read('&execution_status=not.in.(reconciled,failed)&limit=2'),
      read('&execution_status=in.(reconciled,failed)&limit=25'),
    ]);

    if (unresolved.length > 1) {
      return respond(503, {
        code: 'REFUND_EXECUTION_STATE_CONFLICT',
      });
    }

    return respond(200, {
      order_id: orderId,
      stripe_environment: environment,
      execution_enabled:
        environment !== null
        && !!Deno.env.get('STRIPE_SECRET_KEY')?.trim()
        && Deno.env.get('BOULIO_ADMIN_REFUND_EXECUTION_ENABLED')
          === 'enabled',
      unresolved,
      history,
    });
  } catch {
    return respond(503, {
      code: 'REFUND_HISTORY_UNAVAILABLE',
    });
  }
}

async function handleExecuteRefundAction(input: {
  baseUrl: string;
  serviceRoleKey: string;
  adminUser: SupabaseUser;
  body: AdminFulfillmentRequest | null;
  corsHeaders: Record<string, string>;
}) {
  const respond = (
    status: number,
    code: string,
    extra: Record<string, unknown> = {}
  ) => jsonResponse(
    status,
    {
      ok: status >= 200 && status < 300,
      action: 'execute_refund',
      code,
      ...extra,
    },
    input.corsHeaders,
  );

  if (
    Deno.env.get('BOULIO_ADMIN_REFUND_EXECUTION_ENABLED')
      !== 'enabled'
  ) {
    return respond(403, 'REFUND_EXECUTION_DISABLED');
  }

  const environment = parseRefundEnvironment(
    Deno.env.get('STRIPE_EXPECTED_LIVEMODE')
  );

  const stripeSecretKey =
    Deno.env.get('STRIPE_SECRET_KEY')?.trim();

  if (!environment || !stripeSecretKey) {
    return respond(503, 'STRIPE_ENVIRONMENT_NOT_CONFIGURED');
  }

  const body = input.body;

  const orderId = typeof body?.target_id === 'string'
    ? body.target_id.trim() : '';

  const requestId = typeof body?.request_id === 'string'
    ? body.request_id.trim() : '';

  const reason = typeof body?.refund_reason === 'string'
    ? body.refund_reason.trim() : '';

  const amount = body?.refund_amount_cents;

  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    body?.target_type !== 'topup_order'
    || !uuidPattern.test(orderId)
    || !uuidPattern.test(requestId)
    || typeof amount !== 'number'
    || !Number.isSafeInteger(amount)
    || amount <= 0
    || reason.length < 5
    || reason.length > 500
    || body.confirmation !== 'EXECUTE_REFUND'
  ) {
    return respond(400, 'INVALID_REFUND_REQUEST');
  }

  const rpc = async (
    name: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> => {
    try {
      const response = await fetch(
        `${input.baseUrl}/rest/v1/rpc/${name}`,
        {
          method: 'POST',
          headers: buildServiceHeaders(input.serviceRoleKey),
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(15000),
        }
      );

      if (!response.ok) return null;

      const result = await response.json();

      return result
        && typeof result === 'object'
        && !Array.isArray(result)
        && typeof result.result === 'string'
        ? result as Record<string, unknown>
        : null;
    } catch {
      return null;
    }
  };

  const orderResponse = await fetch(
    `${input.baseUrl}/rest/v1/topup_orders`
      + `?id=eq.${encodeURIComponent(orderId)}`
      + '&select=id,user_id,total_usd,payment_status,'
      + 'status,supplier_status,supplier_reference,'
      + 'stripe_payment_intent_id,refunded_amount_usd'
      + '&limit=1',
    {
      headers: buildServiceHeaders(input.serviceRoleKey),
      signal: AbortSignal.timeout(15000),
    }
  );

  if (!orderResponse.ok) {
    return respond(503, 'ORDER_LOOKUP_UNAVAILABLE');
  }

  const orders = await orderResponse.json();

  const order = Array.isArray(orders) ? orders[0] : null;

  if (!order || order.id !== orderId) {
    return respond(404, 'ORDER_NOT_FOUND');
  }

  if (
    typeof order.user_id !== 'string'
    || typeof order.stripe_payment_intent_id !== 'string'
  ) {
    return respond(409, 'PAYMENT_IDENTITY_MISSING');
  }

  const totalCents = Math.round(Number(order.total_usd) * 100);

  const verified = await verifyStripeRefundPayment({
    stripeSecretKey,
    environment,
    paymentIntentId: order.stripe_payment_intent_id,
    orderId,
    userId: order.user_id,
    orderTotalCents: totalCents,
    refundAmountCents: amount,
  });

  if (!verified.ok) {
    return respond(409, verified.code);
  }

  const audit = await insertFulfillmentActionLog(
    input.baseUrl,
    input.serviceRoleKey,
    {
      adminUserId: input.adminUser.id,
      adminEmail: input.adminUser.email,
      action: 'execute_refund',
      targetType: 'topup_order',
      targetId: orderId,
      orderBefore: order,
      orderAfter: order,
      response: {
        ok: true,
        code: 'REFUND_EXECUTION_REQUESTED',
        message: 'Administrator requested a Stripe refund.',
        request_id: requestId,
        amount_cents: amount,
        refund_reason: reason,
        environment,
      },
    }
  );

  if (!audit.ok) {
    return respond(503, 'REFUND_AUDIT_UNAVAILABLE');
  }

  const prepared = await rpc(
    'prepare_topup_refund_execution',
    {
      p_request_id: requestId,
      p_order_id: orderId,
      p_admin_user_id: input.adminUser.id,
      p_payment_intent_id: verified.paymentIntentId,
      p_environment: environment,
      p_amount_cents: amount,
      p_reason: reason,
    }
  );

  if (!prepared) {
    return respond(503, 'REFUND_PREPARATION_UNAVAILABLE', {
      request_id: requestId,
    });
  }

  if (
    prepared.result !== 'prepared'
    && prepared.result !== 'idempotent_replay'
  ) {
    return respond(409, String(prepared.result).toUpperCase(), {
      request_id: requestId,
    });
  }

  const claim = await rpc(
    'claim_topup_refund_submission',
    {
      p_request_id: requestId,
      p_admin_user_id: input.adminUser.id,
      p_environment: environment,
    }
  );

  if (!claim) {
    return respond(503, 'REFUND_CLAIM_UNCERTAIN', {
      request_id: requestId,
      recovery_required: true,
    });
  }

  if (
    claim.result !== 'claimed'
    || claim.submission_authorized !== true
  ) {
    return respond(409, String(claim.result).toUpperCase(), {
      request_id: requestId,
    });
  }

  if (
    claim.request_id !== requestId
    || claim.order_id !== orderId
    || claim.payment_intent_id !== verified.paymentIntentId
    || claim.stripe_environment !== environment
    || claim.amount_cents !== amount
    || claim.idempotency_key
       !== `boulio-topup-refund-${requestId}`
  ) {
    return respond(503, 'REFUND_CLAIM_EVIDENCE_MISMATCH', {
      request_id: requestId,
      recovery_required: true,
    });
  }

  const submitted = await submitStripeRefund({
    stripeSecretKey,
    submissionAuthorized: true,
    requestId,
    orderId,
    paymentIntentId: verified.paymentIntentId,
    environment,
    amountCents: amount,
    idempotencyKey: claim.idempotency_key as string,
  });

  const hasEvidence = 'stripeRefundId' in submitted;

  const persisted = await rpc(
    'record_topup_refund_execution_outcome',
    {
      p_request_id: requestId,
      p_environment: environment,
      p_outcome: hasEvidence
        ? submitted.outcome : 'outcome_unknown',
      p_stripe_refund_id: hasEvidence
        ? submitted.stripeRefundId : null,
      p_payment_intent_id: hasEvidence
        ? submitted.paymentIntentId : null,
      p_amount_cents: hasEvidence
        ? submitted.amountCents : null,
      p_currency: hasEvidence
        ? submitted.currency : null,
    }
  );

  if (!persisted) {
    return respond(503, 'REFUND_OUTCOME_PERSISTENCE_UNCERTAIN', {
      request_id: requestId,
      recovery_required: true,
    });
  }

  const reconciled =
    submitted.outcome === 'succeeded'
    && persisted.result === 'reconciled';

  const failed =
    submitted.outcome === 'failed'
    && persisted.result === 'failed';

  const recoveryRequired = !reconciled && !failed;

  const finalAudit = await insertFulfillmentActionLog(
    input.baseUrl,
    input.serviceRoleKey,
    {
      adminUserId: input.adminUser.id,
      adminEmail: input.adminUser.email,
      action: 'execute_refund',
      targetType: 'topup_order',
      targetId: orderId,
      orderBefore: order,
      orderAfter: null,
      response: {
        ok: reconciled,
        code: String(persisted.result).toUpperCase(),
        request_id: requestId,
        amount_cents: amount,
        stripe_refund_id: hasEvidence
          ? submitted.stripeRefundId : null,
        recovery_required: recoveryRequired,
      },
    }
  );

  return respond(
    reconciled ? 200 : failed ? 409 : 202,
    String(persisted.result).toUpperCase(),
    {
      request_id: requestId,
      order_id: orderId,
      execution_status: persisted.result,
      stripe_refund_id: hasEvidence
        ? submitted.stripeRefundId : null,
      recovery_required: recoveryRequired,
      audit_warning: !finalAudit.ok,
    }
  );
}

async function fetchTopUpOrderForRefundReconcile(baseUrl: string, serviceRoleKey: string, orderId: string) {
  const response = await fetch(
    `${baseUrl}/rest/v1/topup_orders?id=eq.${encodeURIComponent(orderId)}&select=id,created_at,carrier,product_name,recipient_phone,total_usd,payment_status,status,supplier_status,supplier_reference,product_id,stripe_payment_intent_id,refunded_amount_usd&limit=1`,
    {
      headers: buildServiceHeaders(serviceRoleKey),
    },
  );

  if (!response.ok) {
    return null;
  }

  const rows = (await response.json().catch(() => [])) as Array<
    TopUpOrderRow & {
      stripe_payment_intent_id: string | null;
      refunded_amount_usd?: number | string | null;
    }
  >;
  return rows[0] ?? null;
}

// Verifies the bearer token server-side against Supabase Auth (does not
// trust any client- or self-decoded JWT payload). Returns the verified user
// only when Supabase confirms the token is a currently valid session.
async function fetchVerifiedAdminUser(
  baseUrl: string,
  serviceRoleKey: string,
  accessToken: string,
): Promise<SupabaseUser | null> {
  try {
    const response = await fetch(`${baseUrl}/auth/v1/user`, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      return null;
    }

    const data = (await response.json().catch(() => null)) as SupabaseUser | null;
    if (!data || typeof data.id !== 'string' || !data.id.trim()) {
      return null;
    }

    return data;
  } catch {
    return null;
  }
}

function isAdminAllowed(adminUser: SupabaseUser, allowedEmails: string[], allowedUserIds: string[]) {
  const email = normalizeText(adminUser.email);
  if (email && isAdminEmail(email, allowedEmails)) {
    return true;
  }

  if (allowedUserIds.includes(adminUser.id)) {
    return true;
  }

  return false;
}

const TOPUP_ORDER_ADMIN_SELECT =
  'id,created_at,carrier,product_name,recipient_phone,total_usd,payment_status,status,supplier_status,supplier_reference,product_id,refunded_amount_usd,refund_conflict';

async function fetchRecentTopUpOrders(baseUrl: string, serviceRoleKey: string) {
  const response = await fetch(
    `${baseUrl}/rest/v1/topup_orders?select=${TOPUP_ORDER_ADMIN_SELECT}&order=created_at.desc&limit=50`,
    {
      headers: buildServiceHeaders(serviceRoleKey),
    },
  );

  if (!response.ok) {
    return [];
  }

  const rows = (await response.json().catch(() => [])) as TopUpOrderRow[];
  return rows.map(mapTopUpOrderRow);
}

async function fetchTopUpOrderById(baseUrl: string, serviceRoleKey: string, orderId: string) {
  const response = await fetch(
    `${baseUrl}/rest/v1/topup_orders?id=eq.${encodeURIComponent(orderId)}&select=${TOPUP_ORDER_ADMIN_SELECT}&limit=1`,
    {
      headers: buildServiceHeaders(serviceRoleKey),
    },
  );

  if (!response.ok) {
    return null;
  }

  const rows = (await response.json().catch(() => [])) as TopUpOrderRow[];
  return rows[0] ?? null;
}

async function fetchRecentFulfillmentLogs(baseUrl: string, serviceRoleKey: string) {
  const response = await fetch(
    `${baseUrl}/rest/v1/fulfillment_action_logs?select=id,created_at,admin_user_id,admin_email,action,target_type,target_id,order_status_before,supplier_status_before,order_status_after,supplier_status_after,ok,response_code,response_message,supplier_reference,dtone_transaction_id,safe_response&order=created_at.desc&limit=20`,
    {
      headers: buildServiceHeaders(serviceRoleKey),
    },
  );

  if (!response.ok) {
    return [];
  }

  const rows = (await response.json().catch(() => [])) as FulfillmentActionLogRow[];
  return rows.map(mapFulfillmentActionLogRow);
}

function mapTopUpOrderRow(row: TopUpOrderRow) {
  return {
    id: row.id,
    createdAt: row.created_at,
    carrier: row.carrier,
    productName: row.product_name,
    recipientPhone: row.recipient_phone,
    totalUsd: Number(row.total_usd),
    paymentStatus: row.payment_status,
    status: row.status,
    supplierStatus: row.supplier_status,
    supplierReference: row.supplier_reference,
    productId: row.product_id,
    refundedAmountUsd: Number(row.refunded_amount_usd ?? 0),
    refundConflict: row.refund_conflict ?? null,
  };
}

function mapFulfillmentActionLogRow(row: FulfillmentActionLogRow) {
  return {
    id: row.id,
    createdAt: row.created_at,
    adminUserId: row.admin_user_id,
    adminEmail: row.admin_email,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    orderStatusBefore: row.order_status_before,
    supplierStatusBefore: row.supplier_status_before,
    orderStatusAfter: row.order_status_after,
    supplierStatusAfter: row.supplier_status_after,
    ok: row.ok,
    responseCode: row.response_code,
    responseMessage: row.response_message,
    supplierReference: row.supplier_reference,
    dtoneTransactionId: row.dtone_transaction_id,
    safeResponse: row.safe_response,
  };
}

function isManualFulfillmentAction(action: AdminAction): action is 'dry_run' | 'live_manual' | 'check_status' | 'automatic' {
  return action === 'dry_run' || action === 'live_manual' || action === 'check_status' || action === 'automatic';
}

async function insertFulfillmentActionLog(
  baseUrl: string,
  serviceRoleKey: string,
  input: {
    adminUserId: string;
    adminEmail: string | null | undefined;
    action: string;
    targetType: string;
    targetId: string;
    orderBefore: TopUpOrderRow | null;
    orderAfter: TopUpOrderRow | null;
    response: Record<string, unknown>;
  },
) {
  const safeResponse = sanitizeForAudit({
    ...input.response,
    supplier_reference_before: input.orderBefore?.supplier_reference ?? null,
  });
  const responseCode = extractText(input.response, ['code']);
  const responseMessage = extractText(input.response, ['message']);
  const ok = typeof input.response.ok === 'boolean' ? input.response.ok : null;
  const dtoneTransactionId = extractText(input.response, [
    'dtone_transaction_id',
    'dtone_response.reference',
    'dtone_status.reference',
  ]);

  const payload = {
    admin_user_id: input.adminUserId,
    admin_email: normalizeText(input.adminEmail) ?? null,
    action: input.action,
    target_type: input.targetType,
    target_id: input.targetId,
    order_status_before: input.orderBefore?.status ?? null,
    supplier_status_before: input.orderBefore?.supplier_status ?? null,
    order_status_after: input.orderAfter?.status ?? null,
    supplier_status_after: input.orderAfter?.supplier_status ?? null,
    ok,
    response_code: responseCode,
    response_message: responseMessage,
    supplier_reference: input.orderAfter?.supplier_reference ?? input.orderBefore?.supplier_reference ?? null,
    dtone_transaction_id: dtoneTransactionId,
    safe_response: safeResponse,
  };

  try {
    const response = await fetch(`${baseUrl}/rest/v1/fulfillment_action_logs`, {
      method: 'POST',
      headers: {
        ...buildServiceHeaders(serviceRoleKey),
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(payload),
    });

    if (response.ok) {
      return { ok: true as const };
    }
  } catch {
    // Non-fatal. The fulfillment response still returns to the admin client.
  }

  return {
    ok: false as const,
    warning: 'Audit log write failed.',
  };
}

function normalizeText(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function getSafeErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }

  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }

  return 'Unknown error';
}

function truncateSafe(value: string, maxLength: number) {
  if (value.length <= maxLength) {
    return value;
  }

  if (maxLength <= 3) {
    return value.slice(0, Math.max(0, maxLength));
  }

  return `${value.slice(0, maxLength - 3)}...`;
}

function parseJsonRecord(value: string): Record<string, unknown> | null {
  if (!value.trim()) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function sanitizeForAudit(value: unknown, depth = 0): unknown {
  if (value == null) {
    return null;
  }

  if (typeof value === 'string') {
    return truncateSafe(value, 500);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (Array.isArray(value)) {
    if (depth >= 3) {
      return '[truncated]';
    }

    return value.slice(0, 10).map((item) => sanitizeForAudit(item, depth + 1));
  }

  if (!isPlainRecord(value)) {
    return null;
  }

  if (depth >= 3) {
    return '[truncated]';
  }

  const entries = Object.entries(value).slice(0, 40);
  const result: Record<string, unknown> = {};
  for (const [key, entryValue] of entries) {
    if (isSensitiveKey(key)) {
      continue;
    }

    result[key] = sanitizeForAudit(entryValue, depth + 1);
  }

  return result;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSensitiveKey(key: string) {
  const normalized = key.toLowerCase();
  return (
    normalized.includes('secret') ||
    normalized.includes('password') ||
    normalized.includes('token') ||
    normalized.includes('authorization') ||
    normalized.includes('apikey') ||
    normalized.includes('api_key')
  );
}

function extractText(value: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const path = key.split('.');
    const candidate = getNestedValue(value, path);
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }

  return null;
}

function getNestedValue(value: unknown, path: string[]): unknown {
  let current: unknown = value;

  for (const key of path) {
    if (!isPlainRecord(current)) {
      return null;
    }

    current = current[key];
  }

  return current;
}

function parseAdminEmails(value: string | undefined) {
  return (value ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

function parseAdminUserIds(value: string | undefined) {
  return (value ?? '')
    .split(',')
    .map((userId) => userId.trim())
    .filter((userId) => isUuid(userId));
}

function isAdminEmail(email: string, allowedEmails: string[]) {
  return allowedEmails.includes(email.trim().toLowerCase());
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function getBearerToken(headerValue: string | null) {
  if (!headerValue) {
    return null;
  }

  const match = headerValue.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function buildServiceHeaders(serviceRoleKey: string) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
  };
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      ...JSON_HEADERS,
    },
  });
}

async function fetchCommercialAdminData(baseUrl: string, key: string, body: AdminFulfillmentRequest) {
  const action = body.action;
  const page = Number.isInteger(body.page) ? Math.max(0, Math.min(body.page!, 1000)) : 0;
  const search = typeof body.search === 'string' ? body.search.trim().slice(0, 80) : '';
  const accountId = typeof body.account_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.account_id) ? body.account_id : null;
  const read = async (path: string) => {
    const response = await fetch(`${baseUrl}/rest/v1/${path}`, { headers: buildServiceHeaders(key) });
    if (!response.ok) throw new Error('COMMERCIAL_QUERY_FAILED');
    return await response.json();
  };
  if (action === 'commercial_pricing') {
    const environment = body.supplier_environment;

    if (
      environment !== 'preproduction' &&
      environment !== 'production'
    ) {
      throw new Error('INVALID_SUPPLIER_ENVIRONMENT');
    }

    const [products, rules] = await Promise.all([
      read(
        'commercial_supplier_products?' +
        new URLSearchParams({
          select: 'id,supplier_product_id,carrier,product_name,product_type,supplier_cost_usd,supplier_fee_usd,active,verified_at',
          supplier_environment: `eq.${environment}`,
          order: 'carrier.asc,product_name.asc',
        })
      ),
      read(
        'commercial_wholesale_pricing_rules?' +
        new URLSearchParams({
          select: 'id,supplier_product_id,pricing_method,pricing_value,updated_at',
          supplier_environment: `eq.${environment}`,
          active: 'eq.true',
        })
      ),
    ]);

    return {
      supplier_environment: environment,
      products,
      rules,
    };
  }

  if (action === 'commercial_controls') return { controls: await read('rpc/commercial_get_activation_controls') };
  if (action === 'commercial_refund_queue') {
    const select = 'id,account_id,funding_id,requested_cents,refunded_before_cents,reason,status,decision_note,created_at,commercial_accounts!commercial_refund_requests_account_id_fkey(business_name),commercial_credit_fundings!commercial_refund_requests_funding_id_fkey(credit_cents,status,stripe_environment,stripe_payment_intent_id,commercial_funding_refunds(amount_cents))';
    const [pending, recent] = await Promise.all([
      read(`commercial_refund_requests?select=${select}&status=eq.pending&order=created_at.asc&limit=50`),
      read(`commercial_refund_requests?select=${select}&status=in.(approved,rejected)&order=created_at.desc&limit=25`),
    ]);
    const requests = [...pending, ...recent].map((row: any) => {
      const refunded = (row.commercial_credit_fundings?.commercial_funding_refunds ?? []).reduce((total: number, refund: any) => total + Number(refund.amount_cents ?? 0), 0);
      const requested = Number(row.requested_cents);
      const refundedCents = Math.min(
        requested,
        Math.max(0, refunded - Number(row.refunded_before_cents))
      );

      return {
        ...row,
        refunded_cents: refundedCents,
        remaining_cents: requested - refundedCents,
        reconciliation_status:
          row.status === 'approved' && refundedCents >= requested
            ? 'reconciled'
            : row.status === 'approved' && refundedCents > 0
              ? 'partially_reconciled'
              : 'not_reconciled',
      };
    });
    return { requests };
  }
  if (action === 'commercial_overview') return { overview: await read('rpc/commercial_admin_overview') };
  if (action === 'commercial_accounts') {
    const params = new URLSearchParams({ select: 'id,business_name,account_type,status,commercial_wallets!commercial_wallets_account_id_fkey(available_cents,reserved_cents,deficit_cents,wallet_type)', order: 'created_at.desc', limit: '25', offset: String(page * 25) });
    if (search) params.set('business_name', `ilike.*${search.replace(/[*,()]/g, '')}*`);
    return { accounts: await read(`commercial_accounts?${params}`), page };
  }
  if (action === 'commercial_account_detail' && accountId) {
    const [fundings, transactions] = await Promise.all([
      read(`commercial_credit_fundings?select=id,credit_cents,fee_cents,status,stripe_environment,created_at,credited_at&account_id=eq.${accountId}&order=created_at.desc&limit=25`),
      read(`commercial_transactions?select=id,product_name,selling_cents,status,supplier_environment,supplier_external_reference,supplier_transaction_id,settlement_ledger_id,failure_code,created_at,reprocessing_as_original:commercial_transaction_reprocessings!commercial_transaction_reprocessin_original_transaction_id_fkey(replacement_transaction_id),reprocessing_as_replacement:commercial_transaction_reprocessings!commercial_transaction_reproces_replacement_transaction_id_fkey(original_transaction_id)&account_id=eq.${accountId}&order=created_at.desc&limit=25`),
    ]);
    return { fundings, transactions };
  }
  if (action === 'commercial_unresolved') {
    const params = new URLSearchParams({ select: 'id,account_id,product_name,selling_cents,status,supplier_environment,supplier_external_reference,supplier_transaction_id,settlement_ledger_id,failure_code,created_at,reprocessing_as_original:commercial_transaction_reprocessings!commercial_transaction_reprocessin_original_transaction_id_fkey(replacement_transaction_id),reprocessing_as_replacement:commercial_transaction_reprocessings!commercial_transaction_reproces_replacement_transaction_id_fkey(original_transaction_id),commercial_accounts!commercial_transactions_account_id_fkey(business_name)', status: 'in.(unresolved,processing,reserved)', order: 'created_at.asc', limit: '25', offset: String(page * 25) });
    if (search && /^[0-9a-f-]{36}$/i.test(search)) params.set('id', `eq.${search}`);
    else if (search) return { transactions: [], page };
    return { transactions: await read(`commercial_transactions?${params}`), page };
  }
  throw new Error('INVALID_COMMERCIAL_ACTION');
}


async function handleCommercialReprocessing(
  baseUrl: string,
  key: string,
  adminUser: SupabaseUser,
  body: AdminFulfillmentRequest | null,
) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const transactionId = body?.transaction_id;
  const requestId = body?.request_id;
  const reason = typeof body?.reprocessing_reason === 'string'
    ? body.reprocessing_reason.trim()
    : '';

  const fail = (status: number, code: string) =>
    jsonResponse(status, { ok: false, code }, corsHeaders);

  if (
    typeof transactionId !== 'string' ||
    !uuid.test(transactionId) ||
    typeof requestId !== 'string' ||
    !uuid.test(requestId) ||
    reason.length < 5 ||
    reason.length > 1000
  ) {
    return fail(400, 'INVALID_REPROCESSING_REQUEST');
  }

  const audit = (response: Record<string, unknown>) =>
    insertFulfillmentActionLog(baseUrl, key, {
      adminUserId: adminUser.id,
      adminEmail: adminUser.email,
      action: 'commercial_reprocess',
      targetType: 'commercial_transaction',
      targetId: transactionId,
      orderBefore: null,
      orderAfter: null,
      response,
    });

  const rpc = async (
    name: string,
    args: Record<string, unknown>,
  ) => {
    const response = await fetch(
      `${baseUrl}/rest/v1/rpc/${name}`,
      {
        method: 'POST',
        headers: buildServiceHeaders(key),
        body: JSON.stringify(args),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!response.ok) {
      throw new Error('REPROCESSING_RPC_REJECTED');
    }

    return await response.json();
  };

  try {
    const started = await audit({
      ok: true,
      code: 'REPROCESSING_REQUESTED',
    });

    if (!started.ok) {
      return fail(503, 'REPROCESSING_AUDIT_UNAVAILABLE');
    }

    const response = await fetch(
      `${baseUrl}/rest/v1/commercial_transactions` +
      `?id=eq.${transactionId}` +
      '&select=id,status,supplier,supplier_environment,' +
      'supplier_transaction_id,supplier_external_reference,' +
      'failure_code&limit=1',
      {
        headers: buildServiceHeaders(key),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!response.ok) {
      throw new Error('ORIGINAL_TRANSACTION_LOOKUP_FAILED');
    }

    const rows = await response.json();
    const original = Array.isArray(rows) ? rows[0] : null;

    if (
      !original ||
      original.status !== 'failed' ||
      original.supplier !== 'dtone' ||
      original.failure_code !== 'SUPPLIER_REJECTED' ||
      typeof original.supplier_transaction_id !== 'string' ||
      !original.supplier_transaction_id.trim() ||
      typeof original.supplier_external_reference !== 'string' ||
      !uuid.test(original.supplier_external_reference)
    ) {
      await audit({
        ok: false,
        code: 'REPROCESSING_NOT_ELIGIBLE',
      });

      return fail(409, 'REPROCESSING_NOT_ELIGIBLE');
    }

    const environment = await rpc(
      'commercial_sale_environment',
      {},
    );

    if (
      !['preproduction', 'production'].includes(environment) ||
      environment !== original.supplier_environment
    ) {
      return fail(409, 'SUPPLIER_ENVIRONMENT_MISMATCH');
    }

    if (
      environment === 'preproduction' &&
      Deno.env.get('COMMERCIAL_SANDBOX_SALES_ENABLED') !== 'true'
    ) {
      return fail(503, 'COMMERCIAL_SALES_NOT_ENABLED');
    }

    getCommercialDtoneConfig(environment);

    const lookup = async (externalId: string) => {
      const result = await lookupCommercialDtone(
        externalId,
        environment,
      );

      return interpretSupplierLookup({
        httpStatus: result.httpStatus,
        body: result.body,
        totalCount: result.totalCount,
        totalHeaderInvalid: result.totalHeaderInvalid,
        externalId,
      });
    };

    const evidence = interpretCommercialSupplierOutcome(
      await lookup(original.supplier_external_reference),
      original.supplier_external_reference,
    );

    if (
      evidence.action !== 'release' ||
      evidence.supplierTransactionId !==
        original.supplier_transaction_id
    ) {
      await audit({
        ok: false,
        code: 'SUPPLIER_REJECTION_NOT_CONFIRMED',
      });

      return fail(409, 'SUPPLIER_REJECTION_NOT_CONFIRMED');
    }

    const prepared = await rpc(
      'commercial_prepare_reprocessing',
      {
        p_admin_user_id: adminUser.id,
        p_original_transaction_id: transactionId,
        p_request_id: requestId,
        p_reason: reason,
        p_verified_supplier_transaction_id:
          evidence.supplierTransactionId,
        p_verified_external_reference:
          original.supplier_external_reference,
      },
    ) as PreparedCommercialSale;

    if (
      !prepared ||
      typeof prepared.transaction_id !== 'string' ||
      !uuid.test(prepared.transaction_id) ||
      typeof prepared.submission_authorized !== 'boolean'
    ) {
      throw new Error('INVALID_PREPARATION_RESPONSE');
    }

    if (prepared.submission_authorized === false) {
      await audit({
        ok: true,
        code: 'EXISTING_REPLACEMENT_RETURNED',
        status: prepared.status,
        replacement_transaction_id: prepared.transaction_id,
      });

      return jsonResponse(200, {
        ok: true,
        transaction_id: prepared.transaction_id,
        status: prepared.status,
        idempotent: true,
        reconciliation_required:
          !['completed', 'failed'].includes(prepared.status),
      }, corsHeaders);
    }

    if (prepared.supplier_environment !== environment) {
      throw new Error('SUPPLIER_ENVIRONMENT_MISMATCH');
    }

    const result = await executePreparedCommercialSale(
      prepared,
      {
        submit: (payload) =>
          submitCommercialDtone(payload, environment),

        lookup,

        settle: async (
          replacementId,
          externalReference,
          supplierTransactionId,
          outcome,
        ) => {
          const settlement = await rpc(
            'commercial_record_supplier_outcome',
            {
              p_transaction_id: replacementId,
              p_external_reference: externalReference,
              p_supplier_transaction_id: supplierTransactionId,
              p_outcome: outcome,
            },
          );

          if (
            typeof settlement !== 'string' ||
            !uuid.test(settlement)
          ) {
            throw new Error('INVALID_SETTLEMENT_RESPONSE');
          }

          return settlement;
        },
      },
    );

    const terminal = ['completed', 'failed'].includes(
      result.status,
    );

    await audit({
      ok: true,
      code: terminal
        ? 'REPROCESSING_FINISHED'
        : 'REPROCESSING_PENDING',
      status: result.status,
      replacement_transaction_id: result.transaction_id,
    });

    return jsonResponse(terminal ? 200 : 202, {
      ok: true,
      transaction_id: result.transaction_id,
      status: result.status,
      reconciliation_required: !terminal,
    }, corsHeaders);

  } catch {
    await audit({
      ok: false,
      code: 'REPROCESSING_UNAVAILABLE',
    });

    return fail(503, 'REPROCESSING_UNAVAILABLE');
  }
}

async function handleCommercialRecovery(baseUrl: string, key: string, adminSecret: string, adminUser: SupabaseUser, transactionId: unknown) {
  if (typeof transactionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(transactionId)) {
    return jsonResponse(400, { ok: false, code: 'INVALID_TRANSACTION_ID' }, corsHeaders);
  }
  const audit = (response: Record<string, unknown>) => insertFulfillmentActionLog(baseUrl, key, {
    adminUserId: adminUser.id,
    adminEmail: adminUser.email,
    action: 'commercial_recover',
    targetType: 'commercial_transaction',
    targetId: transactionId,
    orderBefore: null,
    orderAfter: null,
    response,
  });
  const started = await audit({ ok: true, code: 'RECOVERY_REQUESTED' });
  if (!started.ok) return jsonResponse(503, { ok: false, code: 'RECOVERY_AUDIT_UNAVAILABLE' }, corsHeaders);
  try {
    const check = await fetch(`${baseUrl}/rest/v1/commercial_transactions?id=eq.${transactionId}&select=id,status,supplier,supplier_environment&limit=1`, {
      headers: buildServiceHeaders(key), redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!check.ok) throw new Error('RECOVERY_LOOKUP_FAILED');
    const rows = await check.json();
    const transaction = Array.isArray(rows) ? rows[0] : null;
    if (!transaction || transaction.supplier !== 'dtone' || !['preproduction', 'production'].includes(transaction.supplier_environment) || !['processing', 'unresolved'].includes(transaction.status)) {
      await audit({ ok: false, code: 'COMMERCIAL_RECOVERY_NOT_ALLOWED' });
      return jsonResponse(409, { ok: false, code: 'COMMERCIAL_RECOVERY_NOT_ALLOWED' }, corsHeaders);
    }
    const response = await fetch(`${baseUrl}/functions/v1/commercial-reconcile-sale`, {
      method: 'POST',
      headers: { ...buildServiceHeaders(key), 'x-fulfillment-admin-secret': adminSecret },
      body: JSON.stringify({ transaction_id: transactionId }),
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
    const result = await response.json().catch(() => ({ ok: false, code: 'RECOVERY_INVALID_RESPONSE' }));
    await audit({ ok: response.ok && result.ok === true, code: result.code ?? (response.status === 202 ? 'RECOVERY_PENDING' : 'RECOVERY_FINISHED'), status: result.status ?? null });
    return jsonResponse(response.status, result, corsHeaders);
  } catch {
    await audit({ ok: false, code: 'RECOVERY_UNAVAILABLE' });
    return jsonResponse(503, { ok: false, code: 'RECOVERY_UNAVAILABLE' }, corsHeaders);
  }
}

async function handleCommercialRefundDecision(baseUrl: string, key: string, adminUser: SupabaseUser, body: AdminFulfillmentRequest | null) {
  const requestId = body?.request_id;
  const decision = body?.decision;
  const note = body?.decision_note?.trim();
  if (!requestId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId) || !['approved','rejected'].includes(decision ?? '') || !note || note.length < 5 || note.length > 1000) {
    return jsonResponse(400, { ok: false, code: 'INVALID_REFUND_DECISION' }, corsHeaders);
  }
  const response = await fetch(`${baseUrl}/rest/v1/rpc/commercial_decide_refund_request`, {
    method: 'POST', headers: buildServiceHeaders(key),
    body: JSON.stringify({ p_request_id: requestId, p_admin_user_id: adminUser.id, p_decision: decision, p_note: note }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) return jsonResponse(409, { ok: false, code: 'REFUND_DECISION_REJECTED' }, corsHeaders);
  await insertFulfillmentActionLog(baseUrl, key, { adminUserId: adminUser.id, adminEmail: adminUser.email, action: `commercial_refund_${decision}`, targetType: 'commercial_refund_request', targetId: requestId, orderBefore: null, orderAfter: null, response: { ok: true, code: 'REFUND_DECISION_RECORDED', status: decision } });
  return jsonResponse(200, { ok: true, request: result }, corsHeaders);
}

async function handleCommercialPricingMutation(
  baseUrl: string,
  key: string,
  adminUser: SupabaseUser,
  body: AdminFulfillmentRequest | null,
) {
  const environment = body?.supplier_environment;
  const productId = body?.supplier_product_id;
  const markup = body?.markup;
  const remove =
    body?.action === 'commercial_remove_wholesale_override';

  if (
    (environment !== 'preproduction' &&
      environment !== 'production') ||
    (productId !== null &&
      (typeof productId !== 'string' || !isUuid(productId))) ||
    (remove && productId === null) ||
    (!remove &&
      (typeof markup !== 'number' ||
        !Number.isFinite(markup) ||
        markup < 0 ||
        markup > 99999999.9999))
  ) {
    return jsonResponse(
      400,
      { ok: false, code: 'INVALID_PRICING_REQUEST' },
      corsHeaders,
    );
  }

  const rpc = remove
    ? 'commercial_admin_remove_wholesale_override'
    : 'commercial_admin_set_wholesale_markup';

  const parameters = {
    p_admin_user_id: adminUser.id,
    p_environment: environment,
    p_product_id: productId,
    ...(remove ? {} : { p_markup: markup }),
  };

  try {
    const response = await fetch(
      `${baseUrl}/rest/v1/rpc/${rpc}`,
      {
        method: 'POST',
        headers: buildServiceHeaders(key),
        body: JSON.stringify(parameters),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      },
    );

    const result = await response.json().catch(() => null);

    if (!response.ok) {
      const knownErrors = [
        'INVALID_MARKUP',
        'INVALID_SUPPLIER_PRODUCT',
        'INVALID_SUPPLIER_ENVIRONMENT',
        'PRODUCT_OVERRIDE_REQUIRED',
        'DEFAULT_PRICING_REQUIRED',
      ];

      const code = knownErrors.includes(result?.message)
        ? result.message
        : 'PRICING_UPDATE_REJECTED';

      return jsonResponse(
        409,
        { ok: false, code },
        corsHeaders,
      );
    }

    if (!result || typeof result !== 'object') {
      throw new Error('INVALID_PRICING_RESPONSE');
    }

    return jsonResponse(
      200,
      { ok: true, result },
      corsHeaders,
    );
  } catch {
    return jsonResponse(
      503,
      { ok: false, code: 'PRICING_UPDATE_UNAVAILABLE' },
      corsHeaders,
    );
  }
}

async function handleCommercialShutdown(baseUrl: string, key: string, adminUser: SupabaseUser, body: AdminFulfillmentRequest | null) {
  const capability = body?.capability;
  const reason = body?.shutdown_reason?.trim();
  const expected = typeof capability === 'string' ? `SHUT DOWN ${capability.toUpperCase().replace('_', ' ')}` : '';
  if (!capability || !['catalog','funding','sales','supplier_submission','all'].includes(capability) || !reason || reason.length < 10 || reason.length > 1000 || body?.confirmation !== expected) {
    return jsonResponse(400, { ok: false, code: 'INVALID_SHUTDOWN_REQUEST' }, corsHeaders);
  }
  try {
    const response = await fetch(`${baseUrl}/rest/v1/rpc/commercial_shutdown_capability`, {
      method: 'POST', headers: buildServiceHeaders(key), redirect: 'error',
      body: JSON.stringify({ p_capability: capability, p_admin_user_id: adminUser.id, p_reason: reason }),
    });
    if (!response.ok) return jsonResponse(503, { ok: false, code: 'SHUTDOWN_UNAVAILABLE' }, corsHeaders);
    const result = await response.json();
    await insertFulfillmentActionLog(baseUrl, key, { adminUserId: adminUser.id, adminEmail: adminUser.email, action: `commercial_shutdown_${capability}`, targetType: 'commercial_activation_controls', targetId: '00000000-0000-0000-0000-000000000001', orderBefore: null, orderAfter: null, response: { ok: true, code: 'SHUTDOWN_RECORDED', previous: result.previous, current: result.current, changed: result.changed } });
    return jsonResponse(200, { ok: true, ...result }, corsHeaders);
  } catch {
    return jsonResponse(503, { ok: false, code: 'SHUTDOWN_UNAVAILABLE' }, corsHeaders);
  }
}

async function handleCommercialRefundExecution(
  baseUrl: string,
  key: string,
  adminUser: SupabaseUser,
  body: AdminFulfillmentRequest | null,
) {
  const action = body?.action;
  const requestId = body?.request_id;
  const executionId = body?.execution_id;

  const respond = (
    status: number,
    code: string,
    extra: Record<string, unknown> = {},
  ) => jsonResponse(status, {
    ok: status >= 200 && status < 300,
    action,
    code,
    ...extra,
  }, corsHeaders);

  const environment = parseRefundEnvironment(
    Deno.env.get('STRIPE_EXPECTED_LIVEMODE')
  );

  const stripeKey =
    Deno.env.get('STRIPE_SECRET_KEY')?.trim() ?? '';

  const enabled =
    Deno.env.get(
      'BOULIO_ADMIN_COMMERCIAL_REFUND_EXECUTION_ENABLED'
    ) === 'enabled';

  if (
    typeof requestId !== 'string' ||
    !isUuid(requestId) ||
    (
      action !== 'commercial_refund_executions' &&
      (typeof executionId !== 'string' || !isUuid(executionId))
    )
  ) {
    return respond(400, 'INVALID_REFUND_IDENTITY');
  }

  const read = async (path: string) => {
    const response = await fetch(
      `${baseUrl}/rest/v1/${path}`,
      {
        headers: buildServiceHeaders(key),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!response.ok) {
      throw new Error('REFUND_LOOKUP_UNAVAILABLE');
    }

    const rows = await response.json();

    if (!Array.isArray(rows)) {
      throw new Error('INVALID_REFUND_LOOKUP');
    }

    return rows;
  };

  const rpc = async (
    name: string,
    parameters: Record<string, unknown>,
  ) => {
    const response = await fetch(
      `${baseUrl}/rest/v1/rpc/${name}`,
      {
        method: 'POST',
        headers: buildServiceHeaders(key),
        body: JSON.stringify(parameters),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!response.ok) {
      throw new Error('REFUND_RPC_UNAVAILABLE');
    }

    return await response.json();
  };

  const audit = (
    code: string,
    extra: Record<string, unknown> = {},
  ) => insertFulfillmentActionLog(baseUrl, key, {
    adminUserId: adminUser.id,
    adminEmail: adminUser.email,
    action: action ?? 'commercial_refund',
    targetType: 'commercial_refund_request',
    targetId: requestId,
    orderBefore: null,
    orderAfter: null,
    response: {
      code,
      execution_id: executionId,
      environment,
      ...extra,
    },
  });

  const executionSelect = [
    'execution_id',
    'request_id',
    'account_id',
    'funding_id',
    'stripe_environment',
    'amount_cents',
    'stripe_refund_id',
    'execution_status',
    'created_at',
    'updated_at',
  ].join(',');

  const terminal = ['reconciled', 'failed'];

  const unresolved = [
    'prepared',
    'submitting',
    'pending',
    'outcome_unknown',
    'reconciliation_required',
  ];

  try {
    const requests = await read(
      'commercial_refund_requests' +
      `?id=eq.${requestId}` +
      '&select=id,account_id,funding_id,status&limit=2'
    );

    if (requests.length !== 1) {
      return respond(404, 'REFUND_REQUEST_NOT_FOUND');
    }

    const request = requests[0];

    if (
      request.id !== requestId ||
      typeof request.account_id !== 'string' ||
      !isUuid(request.account_id) ||
      typeof request.funding_id !== 'string' ||
      !isUuid(request.funding_id)
    ) {
      return respond(503, 'REFUND_REQUEST_IDENTITY_INVALID');
    }

    if (action === 'commercial_refund_executions') {
      const query =
        'commercial_refund_executions' +
        `?request_id=eq.${requestId}` +
        `&select=${executionSelect}` +
        '&order=created_at.desc,execution_id.desc';

      const [active, history] = await Promise.all([
        read(query +
          '&execution_status=not.in.(reconciled,failed)&limit=2'),
        read(query +
          '&execution_status=in.(reconciled,failed)&limit=25'),
      ]);

      if (active.length > 1) {
        return respond(503, 'REFUND_EXECUTION_CONFLICT');
      }

      return respond(200, 'REFUND_EXECUTIONS_LOADED', {
        request_id: requestId,
        stripe_environment: environment,
        execution_enabled:
          enabled && environment !== null && stripeKey !== '',
        unresolved: active[0] ?? null,
        history,
      });
    }

    if (!environment) {
      return respond(503, 'REFUND_ENVIRONMENT_UNAVAILABLE');
    }

    const amount = body?.refund_amount_cents;

    const reason = typeof body?.refund_reason === 'string'
      ? body.refund_reason.trim()
      : '';

    if (action === 'commercial_refund_execute') {
      if (!enabled) {
        return respond(403, 'REFUND_EXECUTION_DISABLED');
      }

      if (
        body?.confirmation !== 'EXECUTE_REFUND' ||
        typeof amount !== 'number' ||
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        reason.length < 5 ||
        reason.length > 500
      ) {
        return respond(400, 'INVALID_REFUND_EXECUTION');
      }
    }

    const executions = await read(
      'commercial_refund_executions' +
      `?execution_id=eq.${executionId}` +
      `&request_id=eq.${requestId}` +
      `&select=${executionSelect},stripe_payment_intent_id` +
      '&limit=2'
    );

    if (executions.length > 1) {
      return respond(503, 'REFUND_EXECUTION_CONFLICT');
    }

    const existing = executions[0] ?? null;

    if (existing && (
      existing.execution_id !== executionId ||
      existing.request_id !== requestId ||
      existing.account_id !== request.account_id ||
      existing.funding_id !== request.funding_id ||
      existing.stripe_environment !== environment ||
      ![...terminal, ...unresolved].includes(
        existing.execution_status
      )
    )) {
      return respond(409, 'REFUND_EXECUTION_MISMATCH');
    }

    if (action === 'commercial_refund_cancel') {
      if (
        body?.confirmation !== 'CANCEL_REFUND' ||
        reason.length < 5 ||
        reason.length > 500 ||
        existing?.execution_status !== 'prepared' ||
        existing.stripe_refund_id !== null
      ) {
        return respond(409, 'REFUND_CANCELLATION_DENIED');
      }

      const logged = await audit(
        'REFUND_CANCELLATION_REQUESTED',
        { cancellation_reason: reason }
      );

      if (!logged.ok) {
        return respond(503, 'REFUND_AUDIT_UNAVAILABLE');
      }

      const result = await rpc(
        'commercial_cancel_prepared_refund',
        {
          p_execution_id: executionId,
          p_admin_user_id: adminUser.id,
          p_environment: environment,
        }
      );

      if (
        result?.result !== 'canceled_before_submission' ||
        result.execution_id !== executionId ||
        result.execution_status !== 'failed' ||
        result.canceled_by !== adminUser.id
      ) {
        return respond(503, 'REFUND_CANCELLATION_UNCERTAIN');
      }

      const finalAudit = await audit(
        'REFUND_CANCELED_BEFORE_SUBMISSION',
        { ok: true }
      );

      return respond(200, 'REFUND_CANCELED_BEFORE_SUBMISSION', {
        execution_id: executionId,
        execution_status: 'failed',
        audit_warning: !finalAudit.ok,
      });
    }

    if (existing && terminal.includes(existing.execution_status)) {
      return respond(200, 'REFUND_ALREADY_TERMINAL', {
        execution_id: executionId,
        execution_status: existing.execution_status,
        stripe_refund_id: existing.stripe_refund_id,
      });
    }

    if (action === 'commercial_refund_execute' && existing) {
      return respond(409, 'REFUND_EXECUTION_ALREADY_EXISTS', {
        execution_id: executionId,
        execution_status: existing.execution_status,
        recovery_required: true,
      });
    }

    if (
      action === 'commercial_refund_recover' &&
      (!existing || existing.execution_status === 'prepared')
    ) {
      return respond(409, 'REFUND_RECOVERY_DENIED');
    }

    if (!stripeKey) {
      return respond(503, 'STRIPE_REFUND_UNAVAILABLE');
    }

    const fundings = await read(
      'commercial_credit_fundings' +
      `?id=eq.${request.funding_id}` +
      '&select=id,account_id,created_by,total_cents,status,' +
      'stripe_environment,stripe_payment_intent_id&limit=2'
    );

    const funding = fundings[0];

    if (
      fundings.length !== 1 ||
      funding.id !== request.funding_id ||
      funding.account_id !== request.account_id ||
      funding.stripe_environment !== environment ||
      typeof funding.created_by !== 'string' ||
      !isUuid(funding.created_by) ||
      typeof funding.stripe_payment_intent_id !== 'string' ||
      !/^pi_[A-Za-z0-9]+$/.test(
        funding.stripe_payment_intent_id
      ) ||
      !Number.isSafeInteger(funding.total_cents) ||
      funding.total_cents <= 0 ||
      (existing &&
        existing.stripe_payment_intent_id !==
          funding.stripe_payment_intent_id)
    ) {
      return respond(409, 'REFUND_FUNDING_MISMATCH');
    }

    const amountCents = existing?.amount_cents ?? amount;

    if (
      typeof amountCents !== 'number' ||
      !Number.isSafeInteger(amountCents) ||
      amountCents <= 0 ||
      amountCents > funding.total_cents
    ) {
      return respond(409, 'INVALID_REFUND_AMOUNT');
    }

    const identity = {
      stripeSecretKey: stripeKey,
      targetType: 'commercial_funding' as const,
      accountId: funding.account_id,
      orderId: funding.id,
      userId: funding.created_by,
      orderTotalCents: funding.total_cents,
      paymentIntentId: funding.stripe_payment_intent_id,
      environment,
    };

    const submissionIdentity = {
      ...identity,
      requestId: executionId!,
      amountCents,
    };

    let evidence: Awaited<ReturnType<typeof submitStripeRefund>>;

    if (action === 'commercial_refund_execute') {
      if (
        request.status !== 'approved' ||
        funding.status !== 'credited'
      ) {
        return respond(409, 'REFUND_NOT_APPROVED');
      }

      const verified = await verifyStripeRefundPayment({
        ...identity,
        refundAmountCents: amountCents,
      });

      if (!verified.ok) {
        return respond(409, verified.code);
      }

      const logged = await audit('REFUND_EXECUTION_REQUESTED', {
        amount_cents: amountCents,
        refund_reason: reason,
        funding_id: funding.id,
        account_id: funding.account_id,
      });

      if (!logged.ok) {
        return respond(503, 'REFUND_AUDIT_UNAVAILABLE');
      }

      const prepared = await rpc(
        'commercial_prepare_refund_execution',
        {
          p_execution_id: executionId,
          p_request_id: requestId,
          p_admin_user_id: adminUser.id,
          p_environment: environment,
          p_amount_cents: amountCents,
        }
      );

      if (
        prepared?.result !== 'prepared' ||
        prepared.execution_id !== executionId ||
        prepared.execution_status !== 'prepared' ||
        prepared.submission_authorized !== false
      ) {
        return respond(409, 'REFUND_PREPARATION_NOT_AUTHORIZED', {
          execution_id: executionId,
          recovery_required: true,
        });
      }

      const claim = await rpc(
        'commercial_claim_refund_submission',
        {
          p_execution_id: executionId,
          p_admin_user_id: adminUser.id,
          p_environment: environment,
        }
      );

      if (
        claim?.result !== 'claimed' ||
        claim.submission_authorized !== true ||
        claim.execution_id !== executionId ||
        claim.request_id !== requestId ||
        claim.account_id !== funding.account_id ||
        claim.funding_id !== funding.id ||
        claim.payment_intent_id !== identity.paymentIntentId ||
        claim.stripe_environment !== environment ||
        claim.amount_cents !== amountCents ||
        claim.idempotency_key !==
          `boulio-commercial-refund-${executionId}`
      ) {
        return respond(409, 'REFUND_SUBMISSION_NOT_AUTHORIZED', {
          execution_id: executionId,
          recovery_required: true,
        });
      }

      evidence = await submitStripeRefund({
        ...submissionIdentity,
        submissionAuthorized: true,
        idempotencyKey: claim.idempotency_key,
      });
    } else if (action === 'commercial_refund_recover') {
      const logged = await audit('REFUND_RECOVERY_REQUESTED');

      if (!logged.ok) {
        return respond(503, 'REFUND_AUDIT_UNAVAILABLE');
      }

      evidence = await recoverStripeRefund({
        ...submissionIdentity,
        stripeRefundId: existing.stripe_refund_id,
      });
    } else {
      return respond(400, 'INVALID_REFUND_ACTION');
    }

    const verifiedEvidence = 'stripeRefundId' in evidence
      ? evidence
      : null;

    const result = await rpc(
      'commercial_record_refund_outcome',
      {
        p_execution_id: executionId,
        p_environment: environment,
        p_outcome: verifiedEvidence?.outcome ?? 'outcome_unknown',
        p_stripe_refund_id: verifiedEvidence?.stripeRefundId ?? null,
        p_payment_intent_id: verifiedEvidence?.paymentIntentId ?? null,
        p_amount_cents: verifiedEvidence?.amountCents ?? null,
        p_currency: verifiedEvidence?.currency ?? null,
      }
    );

    const status = result?.execution_status;

    if (
      result?.execution_id !== executionId ||
      ![...terminal, ...unresolved].includes(status)
    ) {
      return respond(503, 'REFUND_RECONCILIATION_UNCERTAIN', {
        execution_id: executionId,
        recovery_required: true,
      });
    }

    const recoveryRequired = !terminal.includes(status);

    const finalAudit = await audit(
      `REFUND_${status.toUpperCase()}`,
      {
        ok: status === 'reconciled',
        execution_status: status,
        stripe_refund_id: result.stripe_refund_id ?? null,
        recovery_required: recoveryRequired,
      }
    );

    return respond(
      status === 'reconciled' ? 200 :
      status === 'failed' ? 409 : 202,
      `REFUND_${status.toUpperCase()}`,
      {
        execution_id: executionId,
        execution_status: status,
        stripe_refund_id: result.stripe_refund_id ?? null,
        recovery_required: recoveryRequired,
        audit_warning: !finalAudit.ok,
      }
    );
  } catch {
    return respond(503, 'COMMERCIAL_REFUND_UNAVAILABLE', {
      execution_id: executionId,
      recovery_required: true,
    });
  }
}
