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

type AdminAction =
  | 'list'
  | 'list_logs'
  | 'dry_run'
  | 'live_manual'
  | 'check_status'
  | 'automatic'
  | 'reconcile_refund'
  | 'commercial_overview'
  | 'commercial_accounts'
  | 'commercial_account_detail'
  | 'commercial_unresolved'
  | 'commercial_recover'
  | 'commercial_reprocess'
  | 'commercial_refund_queue'
  | 'commercial_refund_decide'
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
  search?: string;
  page?: number;
  account_id?: string;
  transaction_id?: string;
  reprocessing_reason?: string;
  request_id?: string;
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

    if (action === 'commercial_shutdown') {
      return await handleCommercialShutdown(baseUrl, serviceRoleKey, adminUser, body);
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
      const { refunded_before_cents, ...safeRow } = row;
      return { ...safeRow, reconciliation_status: row.status === 'approved' && refunded - Number(refunded_before_cents) >= Number(row.requested_cents) ? 'reconciled' : 'not_reconciled' };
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
