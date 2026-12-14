// Supabase Edge Function: fulfill-topup
//
// Dry-run fulfillment prep only plus a locked-down manual live path.
// Required environment variables:
// - SUPABASE_URL
// - SUPABASE_SERVICE_ROLE_KEY
// - DTONE_API_BASE_URL
// - DTONE_API_USERNAME
// - DTONE_API_PASSWORD
// - FULFILLMENT_ADMIN_SECRET
// - BOULIO_AUTO_FULFILLMENT
// - BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS
// - BOULIO_AUTO_RECONCILE
// - BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS
//
// This function validates a paid top-up order, loads the exact mapped DT One
// product, normalizes the recipient phone, and either:
// - returns a safe preview of the payload that would be sent later, or
// - when explicitly requested with live_manual and a matching admin secret,
//   sends the real DT One request from the server.
//
// Every mode (dry_run, live_manual, check_status) requires a valid
// x-fulfillment-admin-secret header matching FULFILLMENT_ADMIN_SECRET. This
// function is only reachable in practice via admin-fulfillment-action, which
// verifies the caller is a signed-in allowlisted admin before attaching this
// secret server-side; the browser never sees it.
//
// It never exposes DT One credentials to the client. It marks an order
// completed only when DT One returns a confirmed success response.
// mode automatic is the first-send path used after a verified payment. It
// stays off unless BOULIO_AUTO_FULFILLMENT=enabled, and it never recovers a
// failed or already referenced order.
// mode reconcile polls one already pending supplier reference with the same
// Check Status GET. It stays off unless BOULIO_AUTO_RECONCILE=enabled and the
// order is listed in BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS. It does not create
// a supplier transaction or change the payment. Refunded orders with an
// existing supplier reference may still be reconciled read-only.
//
// A failed paid order can be reconciled through check_status. check_status
// never creates a supplier transaction. live_manual sends again only after a
// fresh lookup shows the previous request was not accepted, or that DT One
// terminally rejected it.

import {
  executeAutomaticFirstSend,
  isAutoFulfillmentEnabled,
  type SupplierSendResult,
} from "../_shared/autoFulfillment.ts";
import {
  executeReconcileAttempt,
  isAutoReconcileEnabled,
  type ReconcileAuditRecord,
  type ReconcileCheckResult,
  type ReconcileOrderState,
} from "../_shared/autoReconcile.ts";
import { isAutomationAuthorized } from "../_shared/automationAuthorization.ts";
import {
  fulfillmentPreparationDecision,
  hasDtOneErrorCode,
  interpretSupplierLookup,
  nextRejectedSupplierReference,
  reconciliationUpdate,
  supplierRetryDecision,
  DTONE_EXTERNAL_ID_ALREADY_USED_CODE,
  type SupplierLookup,
} from "../_shared/supplierRecovery.ts";

type FulfillmentTargetType = "topup_order" | "data_request";
type FulfillmentMode = "dry_run" | "live_manual" | "check_status" | "automatic";
type RequestedMode = FulfillmentMode | "reconcile";

type FulfillTopupRequest = {
  target_type?: FulfillmentTargetType;
  target_id?: string;
  mode?: RequestedMode;
};

type TopUpOrderRow = {
  id: string;
  created_at?: string | null;
  paid_at?: string | null;
  product_id: string | null;
  carrier: string;
  product_type: string;
  product_name: string;
  recipient_phone: string;
  amount_usd: number | string;
  service_fee_usd: number | string;
  total_usd: number | string;
  status: string;
  payment_status: string;
  refunded_amount_usd?: number | string | null;
  supplier_status: string;
  supplier_reference: string | null;
  updated_at?: string | null;
};

type TopUpProductRow = {
  id: string;
  carrier: string;
  product_type: string;
  name: string;
  bundle_label: string | null;
  amount_usd: number | string;
  active: boolean;
  external_provider: string | null;
  external_product_id: string | null;
  external_product_metadata: Record<string, unknown> | null;
};

type DtOneFixedPayload = {
  product_id: string;
  credit_party_identifier: {
    mobile_number: string;
  };
  external_id: string;
  auto_confirm: true;
};

type DtOneRangedSourceAmountPayload = DtOneFixedPayload & {
  calculation_mode: "SOURCE_AMOUNT";
  source: {
    unit_type: "CURRENCY";
    unit: "USD";
    amount: number;
  };
};

type PreparedFulfillment = {
  order: TopUpOrderRow;
  product: TopUpProductRow;
  recipientPhone: string;
  dtoneMobileNumber: string;
  externalId: string;
  payloadPreview: DtOneFixedPayload | DtOneRangedSourceAmountPayload;
};

type DryRunSuccessResponse = {
  ok: true;
  dry_run: true;
  ready_for_fulfillment: true;
  target_type: "topup_order";
  target_id: string;
  order: {
    id: string;
    carrier: string;
    recipient_phone: string;
    product_name: string;
    amount_usd: string;
    service_fee_usd: string;
    total_usd: string;
  };
  dtone_payload_preview: PreparedFulfillment["payloadPreview"];
  message: string;
};

type LiveManualSuccessResponse = {
  ok: true;
  dry_run: false;
  live_manual: true;
  ready_for_fulfillment: true;
  target_type: "topup_order";
  target_id: string;
  order: {
    id: string;
    carrier: string;
    recipient_phone: string;
    product_name: string;
    amount_usd: string;
    service_fee_usd: string;
    total_usd: string;
    status: string;
    supplier_status: string;
    supplier_reference: string | null;
  };
  dtone_payload: PreparedFulfillment["payloadPreview"];
  dtone_response: {
    http_status: number;
    status: string | null;
    reference: string | null;
  };
  message: string;
};

type CheckStatusSuccessResponse = {
  ok: true;
  dry_run: false;
  check_status: true;
  ready_for_fulfillment: true;
  target_type: "topup_order";
  target_id: string;
  order: {
    id: string;
    carrier: string;
    recipient_phone: string;
    product_name: string;
    amount_usd: string;
    service_fee_usd: string;
    total_usd: string;
    status: string;
    supplier_status: string;
    supplier_reference: string | null;
  };
  dtone_status: number;
  dtone_transaction_id: string | null;
  dtone_external_id: string | null;
  dtone_status_summary: string;
  supplier_evidence?: string;
  message: string;
};

type DtOneConfigOk = {
  ok: true;
  baseUrl: string;
  username: string;
  password: string;
  transactionsPath: string;
  transactionLookupPath: string;
};

type LiveManualFailureDetails = {
  dtone_status?: number;
  dtone_body_excerpt?: string;
  dtone_response_excerpt?: string;
  dtone_endpoint?: string;
  dtone_transaction_id?: string | null;
  dtone_external_id?: string | null;
  dtone_status_summary?: string | null;
  supplier_evidence?: string;
  previous_supplier_reference?: string | null;
};

type FulfillmentErrorCode =
  | "UNAUTHORIZED_NO_AUTH_HEADER"
  | "UNAUTHORIZED_ADMIN_SECRET_INVALID"
  | "INVALID_REQUEST"
  | "FULFILLMENT_NOT_READY"
  | "FULFILLMENT_ALREADY_CLAIMED"
  | "FULFILLMENT_CLAIM_FAILED"
  | "FULFILLMENT_FINALIZE_FAILED"
  | "FULFILLMENT_UNCONFIRMED"
  | "ORDER_NOT_FOUND"
  | "PRODUCT_ID_MISSING"
  | "PRODUCT_NOT_FOUND"
  | "PRODUCT_NOT_MAPPED"
  | "INVALID_PRODUCT_MAPPING"
  | "DTONE_NOT_CONFIGURED"
  | "DTONE_REQUEST_FAILED"
  | "DTONE_HTTP_ERROR"
  | "DTONE_INVALID_RESPONSE"
  | "DTONE_TRANSACTION_NOT_FOUND"
  | "SUPPLIER_REQUEST_NOT_ACCEPTED"
  | "SUPPLIER_RETRY_BLOCKED"
  | "SUPPLIER_STATUS_AMBIGUOUS"
  | "SUPPLIER_REFERENCE_ALREADY_USED"
  | "AUTOMATION_DISABLED";

type FulfillmentErrorResponse = {
  ok: false;
  dry_run: boolean;
  live_manual?: true;
  ready_for_fulfillment: false;
  code: FulfillmentErrorCode;
  message: string;
  target_type: "topup_order";
  target_id: string;
} & LiveManualFailureDetails;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, authorization, x-fulfillment-admin-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const JSON_HEADERS = {
  "Content-Type": "application/json",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return jsonResponse(200, { ok: true }, corsHeaders);
  }

  if (req.method !== "POST") {
    return jsonResponse(
      405,
      errorResponse("unknown", false, "INVALID_REQUEST", "Method not allowed."),
      corsHeaders,
    );
  }

  const baseUrl = Deno.env.get("SUPABASE_URL")?.trim().replace(/\/$/, "");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();

  if (!baseUrl || !serviceRoleKey) {
    return jsonResponse(
      500,
      errorResponse(
        "unknown",
        false,
        "DTONE_NOT_CONFIGURED",
        "Supabase is not configured for fulfillment.",
      ),
      corsHeaders,
    );
  }

  const authorization = req.headers.get("authorization");
  if (!authorization?.trim()) {
    return jsonResponse(
      401,
      errorResponse(
        "unknown",
        false,
        "UNAUTHORIZED_NO_AUTH_HEADER",
        "Missing authorization header",
      ),
      corsHeaders,
    );
  }

  const body = (await req
    .json()
    .catch(() => null)) as FulfillTopupRequest | null;
  const targetType = body?.target_type;
  const targetId = body?.target_id?.trim();
  const mode = body?.mode;

  if (
    targetType !== "topup_order" ||
    !targetId ||
    (mode !== "dry_run" &&
      mode !== "live_manual" &&
      mode !== "check_status" &&
      mode !== "automatic" &&
      mode !== "reconcile")
  ) {
    return jsonResponse(
      400,
      errorResponse(
        targetId ?? "unknown",
        false,
        "INVALID_REQUEST",
        "target_type must be topup_order, mode must be dry_run, live_manual, check_status, automatic, or reconcile, and target_id is required.",
      ),
      corsHeaders,
    );
  }

  if (mode === "automatic" && !isAutoFulfillmentEnabled(Deno.env.get("BOULIO_AUTO_FULFILLMENT"))) {
    return jsonResponse(
      409,
      errorResponse(
        targetId,
        false,
        "AUTOMATION_DISABLED",
        "Automatic fulfillment is disabled.",
      ),
      corsHeaders,
    );
  }

  // Every mode (including dry_run) requires the shared admin secret. This
  // function is only ever meant to be reached via the admin-fulfillment-action
  // wrapper, which verifies the caller is a signed-in allowlisted admin and
  // then attaches this secret server-side. Requiring it here for all modes
  // closes off direct client access to order details and DT One preview data.
  {
    const adminSecret = Deno.env.get("FULFILLMENT_ADMIN_SECRET")?.trim();
    const requestSecret = req.headers.get("x-fulfillment-admin-secret")?.trim();

    if (!adminSecret) {
      return jsonResponse(
        500,
        errorResponse(
          targetId,
          true,
          "DTONE_NOT_CONFIGURED",
          "Fulfillment admin secret is not configured.",
        ),
        corsHeaders,
      );
    }

    if (!requestSecret || requestSecret !== adminSecret) {
      return jsonResponse(
        403,
        errorResponse(
          targetId,
          true,
          "UNAUTHORIZED_ADMIN_SECRET_INVALID",
          "Invalid admin secret for this fulfillment request.",
        ),
        corsHeaders,
      );
    }
  }

  const order = await fetchTopUpOrderById(baseUrl, serviceRoleKey, targetId);
  if (!order) {
    if (mode === "automatic") {
      await recordAutomaticFulfillmentAudit(baseUrl, serviceRoleKey, {
        targetId,
        ok: false,
        code: "ORDER_NOT_FOUND",
        message: "Top-up order not found.",
        orderStatusBefore: null,
        supplierStatusBefore: null,
        orderStatusAfter: null,
        supplierStatusAfter: null,
        supplierReference: null,
      });
    }
    return jsonResponse(
      404,
      errorResponse(
        targetId,
        mode === "dry_run",
        "ORDER_NOT_FOUND",
        "Top-up order not found.",
        mode === "live_manual",
      ),
      corsHeaders,
    );
  }

  if (mode === "reconcile") {
    return runAutomaticStatusReconcile(baseUrl, serviceRoleKey, order, targetId);
  }

  if (mode === "automatic" && !isAutomationAuthorized({
    mode: Deno.env.get("BOULIO_AUTO_FULFILLMENT_MODE"),
    orderId: targetId,
    allowlist: Deno.env.get("BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS"),
    cutoff: Deno.env.get("BOULIO_AUTOMATION_GENERAL_CUTOFF"),
    order,
  })) {
    return jsonResponse(409, errorResponse(targetId, false, "BETA_ORDER_UNAUTHORIZED", "Automatic fulfillment is not authorized for this order."), corsHeaders);
  }

  const readiness = await prepareFulfillment(
    baseUrl,
    serviceRoleKey,
    order,
    targetId,
    mode,
  );
  if ("error" in readiness) {
    if (mode === "automatic") {
      await recordAutomaticFulfillmentAudit(baseUrl, serviceRoleKey, {
        targetId,
        ok: false,
        code: readiness.error.code,
        message: readiness.error.message,
        orderStatusBefore: order.status,
        supplierStatusBefore: order.supplier_status,
        orderStatusAfter: order.status,
        supplierStatusAfter: order.supplier_status,
        supplierReference: order.supplier_reference,
      });
    }
    return jsonResponse(
      readiness.error.httpStatus,
      errorResponse(
        targetId,
        mode === "dry_run",
        readiness.error.code,
        readiness.error.message,
        mode === "live_manual",
      ),
      corsHeaders,
    );
  }

  if (mode === "dry_run") {
    return jsonResponse(
      200,
      buildDryRunResponse(readiness.prepared),
      corsHeaders,
    );
  }

  if (mode === "check_status") {
    const liveResult = await runCheckStatusReconciliation(
      baseUrl,
      serviceRoleKey,
      readiness.prepared,
    );
    if (!liveResult.ok) {
      return jsonResponse(
        liveResult.httpStatus,
        liveResult.response,
        corsHeaders,
      );
    }

    return jsonResponse(200, liveResult.response, corsHeaders);
  }

  if (mode === "automatic") {
    const automaticResult = await runAutomaticFulfillment(
      baseUrl,
      serviceRoleKey,
      readiness.prepared,
    );
    await recordAutomaticFulfillmentAudit(baseUrl, serviceRoleKey, {
      targetId,
      ok: automaticResult.ok,
      code: automaticResult.code,
      message: automaticResult.message,
      orderStatusBefore: order.status,
      supplierStatusBefore: order.supplier_status,
      orderStatusAfter: automaticResult.orderStatus,
      supplierStatusAfter: automaticResult.supplierStatus,
      supplierReference: automaticResult.supplierReference,
    });
    return jsonResponse(automaticResult.httpStatus, automaticResult.response, corsHeaders);
  }

  const liveResult = await runLiveManualFulfillment(
    baseUrl,
    serviceRoleKey,
    readiness.prepared,
  );
  if (!liveResult.ok) {
    return jsonResponse(
      liveResult.httpStatus,
      liveResult.response,
      corsHeaders,
    );
  }

  return jsonResponse(200, liveResult.response, corsHeaders);
});

function buildDryRunResponse(
  prepared: PreparedFulfillment,
): DryRunSuccessResponse {
  return {
    ok: true,
    dry_run: true,
    ready_for_fulfillment: true,
    target_type: "topup_order",
    target_id: prepared.order.id,
    order: {
      id: prepared.order.id,
      carrier: prepared.order.carrier,
      recipient_phone: prepared.recipientPhone,
      product_name: prepared.order.product_name,
      amount_usd: toMoneyString(prepared.order.amount_usd),
      service_fee_usd: toMoneyString(prepared.order.service_fee_usd),
      total_usd: toMoneyString(prepared.order.total_usd),
    },
    dtone_payload_preview: prepared.payloadPreview,
    message: "Dry run passed. No DT One transaction was sent.",
  };
}

async function prepareFulfillment(
  baseUrl: string,
  serviceRoleKey: string,
  order: TopUpOrderRow,
  targetId: string,
  mode: FulfillmentMode,
): Promise<
  | { prepared: PreparedFulfillment }
  | {
      error: {
        httpStatus: number;
        code: FulfillmentErrorCode;
        message: string;
      };
    }
> {
  const orderReadiness = validateTopUpOrderReadiness(order, mode);
  if (!orderReadiness.readyForFulfillment) {
    return { error: orderReadiness };
  }

  // Note: whether this order is still eligible to be *sent* to DT One (i.e.
  // has no supplier_reference yet) is enforced atomically by
  // claim_topup_fulfillment inside runLiveManualFulfillment, not here. This
  // shared preparation step also backs dry_run and check_status, and
  // check_status specifically needs to run *after* a supplier_reference
  // already exists in order to reconcile it.

  if (!order.product_id) {
    return {
      error: {
        httpStatus: 409,
        code: "PRODUCT_ID_MISSING",
        message:
          "This order is missing product_id. Backfill older orders before exact fulfillment.",
      },
    };
  }

  const product = await fetchProductById(
    baseUrl,
    serviceRoleKey,
    order.product_id,
  );
  if (!product) {
    return {
      error: {
        httpStatus: 409,
        code: "PRODUCT_NOT_FOUND",
        message: "Linked product could not be found for this order.",
      },
    };
  }

  const productValidation = validateProductMapping(product, {
    expectedProductId: order.product_id,
    carrier: order.carrier,
    productType: order.product_type,
    productName: order.product_name,
    amountUsd: Number(order.amount_usd),
  });

  if (!productValidation.readyForFulfillment) {
    return { error: productValidation };
  }

  const recipientPhone = normalizeRecipientPhoneForDtOne(order.recipient_phone);
  if (!recipientPhone) {
    return {
      error: {
        httpStatus: 409,
        code: "FULFILLMENT_NOT_READY",
        message: "Recipient phone cannot be normalized for DT One.",
      },
    };
  }

  return {
    prepared: {
      order,
      product,
      recipientPhone,
      dtoneMobileNumber: buildDtOneMobileNumber(recipientPhone),
      externalId: buildExternalId(order.id),
      payloadPreview: buildDtOnePayloadPreview(
        product,
        buildDtOneMobileNumber(recipientPhone),
        buildExternalId(order.id),
        Number(order.amount_usd),
      ),
    },
  };
}

async function runAutomaticFulfillment(
  baseUrl: string,
  serviceRoleKey: string,
  prepared: PreparedFulfillment,
): Promise<{
  ok: boolean;
  httpStatus: number;
  code: string;
  message: string;
  orderStatus: string;
  supplierStatus: string;
  supplierReference: string | null;
  response: FulfillmentErrorResponse | {
    ok: true;
    dry_run: false;
    automatic: true;
    ready_for_fulfillment: true;
    target_type: "topup_order";
    target_id: string;
    code: string;
    order: {
      id: string;
      status: string;
      supplier_status: string;
      supplier_reference: string | null;
    };
    message: string;
  };
}> {
  const unchanged = {
    orderStatus: prepared.order.status,
    supplierStatus: prepared.order.supplier_status,
    supplierReference: prepared.order.supplier_reference,
  };
  const dtoneConfig = getDtoneConfig();
  if (!dtoneConfig.ok) {
    const response = errorResponse(
      prepared.order.id,
      false,
      "DTONE_NOT_CONFIGURED",
      dtoneConfig.message,
    );
    return {
      ok: false,
      httpStatus: 500,
      code: response.code,
      message: response.message,
      ...unchanged,
      response,
    };
  }

  const result = await executeAutomaticFirstSend({
    order: {
      id: prepared.order.id,
      payment_status: prepared.order.payment_status,
      status: prepared.order.status,
      supplier_status: prepared.order.supplier_status,
      supplier_reference: prepared.order.supplier_reference,
      recipient_phone: prepared.order.recipient_phone,
    },
    externalId: prepared.externalId,
    claim: async (orderId, externalId) => {
      const claim = await claimTopUpFulfillment(baseUrl, serviceRoleKey, orderId, externalId);
      if (!claim.ok) {
        return { ok: false as const };
      }
      if (!claim.claimed) {
        return { ok: true as const, claimed: false as const };
      }
      return {
        ok: true as const,
        claimed: true as const,
        supplierReference: claim.row.supplier_reference ?? externalId,
      };
    },
    finalize: async (orderId, update) => {
      const finalized = await finalizeTopUpFulfillment(baseUrl, serviceRoleKey, orderId, {
        supplier_status: update.supplierStatus,
        status: update.orderStatus,
        supplier_reference: update.supplierReference,
      });
      return { ok: finalized.ok, finalized: finalized.ok && finalized.finalized };
    },
    send: (externalId) => sendAutomaticSupplier(prepared, dtoneConfig, externalId),
  });

  if (!result.ok) {
    const response = errorResponse(
      prepared.order.id,
      false,
      result.code as FulfillmentErrorCode,
      result.message,
    );
    return {
      ok: false,
      httpStatus: result.httpStatus,
      code: result.code,
      message: result.message,
      orderStatus: result.orderStatus,
      supplierStatus: result.supplierStatus,
      supplierReference: result.supplierReference,
      response,
    };
  }

  return {
    ok: true,
    httpStatus: result.httpStatus,
    code: result.code,
    message: result.message,
    orderStatus: result.orderStatus,
    supplierStatus: result.supplierStatus,
    supplierReference: result.supplierReference,
    response: {
      ok: true,
      dry_run: false,
      automatic: true,
      ready_for_fulfillment: true,
      target_type: "topup_order",
      target_id: prepared.order.id,
      code: result.code,
      order: {
        id: prepared.order.id,
        status: result.orderStatus,
        supplier_status: result.supplierStatus,
        supplier_reference: result.supplierReference,
      },
      message: result.message,
    },
  };
}

async function sendAutomaticSupplier(
  prepared: PreparedFulfillment,
  config: DtOneConfigOk,
  externalId: string,
): Promise<SupplierSendResult> {
  try {
    const response = await callDtOne(
      { ...prepared.payloadPreview, external_id: externalId },
      config,
    );
    if (!response.ok) {
      if (hasDtOneErrorCode(response.body, DTONE_EXTERNAL_ID_ALREADY_USED_CODE)) {
        return { kind: "ambiguous", code: "SUPPLIER_REFERENCE_ALREADY_USED" };
      }
      return { kind: "rejected", httpStatus: response.httpStatus };
    }
    if (!response.body) {
      return { kind: "ambiguous", code: "DTONE_INVALID_RESPONSE" };
    }
    const summary = summarizeDtOneResponse(response);
    if (summary.outcome === "success") {
      return { kind: "success" };
    }
    if (summary.outcome === "pending") {
      return { kind: "pending" };
    }
    return { kind: "rejected", httpStatus: summary.httpStatus };
  } catch {
    return { kind: "ambiguous", code: "FULFILLMENT_UNCONFIRMED" };
  }
}

function reconcileOrderState(order: TopUpOrderRow): ReconcileOrderState {
  return {
    id: order.id,
    payment_status: order.payment_status,
    refunded_amount_usd: order.refunded_amount_usd ?? 0,
    status: order.status,
    supplier_status: order.supplier_status,
    supplier_reference: order.supplier_reference,
    updated_at: order.updated_at ?? null,
  };
}

async function runAutomaticStatusReconcile(
  baseUrl: string,
  serviceRoleKey: string,
  order: TopUpOrderRow,
  targetId: string,
) {
  if (!isAutoReconcileEnabled(Deno.env.get("BOULIO_AUTO_RECONCILE"))) {
    return jsonResponse(
      409,
      {
        ok: false,
        code: "AUTOMATION_DISABLED",
        target_id: targetId,
        lookup_performed: false,
      },
      corsHeaders,
    );
  }

  if (!isAutomationAuthorized({
    mode: Deno.env.get("BOULIO_AUTO_RECONCILE_MODE"),
    orderId: targetId,
    allowlist: Deno.env.get("BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS"),
    cutoff: Deno.env.get("BOULIO_AUTOMATION_GENERAL_CUTOFF"),
    order,
  })) {
    return jsonResponse(
      409,
      {
        ok: false,
        code: "BETA_ORDER_UNAUTHORIZED",
        target_id: targetId,
        lookup_performed: false,
        payment_status: order.payment_status,
        supplier_reference: order.supplier_reference,
      },
      corsHeaders,
    );
  }

  const audits = await fetchReconcileAudits(baseUrl, serviceRoleKey, targetId);
  if (!audits) {
    return jsonResponse(
      200,
      {
        ok: false,
        code: "AUDIT_READ_FAILED",
        target_id: targetId,
        lookup_performed: false,
        payment_status: order.payment_status,
        supplier_reference: order.supplier_reference,
      },
      corsHeaders,
    );
  }

  const result = await executeReconcileAttempt({
    now: Date.now(),
    order: reconcileOrderState(order),
    audits,
    reconfirm: async () => {
      const fresh = await fetchTopUpOrderById(baseUrl, serviceRoleKey, targetId);
      return fresh ? reconcileOrderState(fresh) : null;
    },
    beginAttempt: (supplierReference) =>
      beginReconcileAudit(baseUrl, serviceRoleKey, order, supplierReference),
    finishAttempt: (id, attempt) => finishReconcileAudit(baseUrl, serviceRoleKey, id, attempt),
    checkStatus: (supplierReference) =>
      checkPendingSupplierStatus(baseUrl, serviceRoleKey, targetId, supplierReference),
  });

  return jsonResponse(
    200,
    {
      ok: result.code === "SUPPLIER_DELIVERED" || result.code === "SUPPLIER_PENDING" || result.code === "SUPPLIER_REJECTED",
      code: result.code,
      target_id: targetId,
      lookup_performed: result.lookupCalled,
      payment_status: result.paymentStatus,
      supplier_reference: result.supplierReference,
    },
    corsHeaders,
  );
}

async function fetchReconcileAudits(
  baseUrl: string,
  serviceRoleKey: string,
  targetId: string,
): Promise<ReconcileAuditRecord[] | null> {
  try {
    const response = await fetch(
      `${baseUrl}/rest/v1/fulfillment_action_logs?action=eq.auto_reconcile&target_id=eq.${encodeURIComponent(targetId)}&select=target_id,supplier_reference,created_at,response_code&order=created_at.asc&limit=100`,
      { headers: buildServiceHeaders(serviceRoleKey) },
    );
    if (!response.ok) {
      await response.arrayBuffer().catch(() => undefined);
      return null;
    }
    const rows = (await response.json().catch(() => null)) as ReconcileAuditRecord[] | null;
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

async function beginReconcileAudit(
  baseUrl: string,
  serviceRoleKey: string,
  order: TopUpOrderRow,
  supplierReference: string,
): Promise<{ ok: true; id: string } | { ok: false }> {
  try {
    const response = await fetch(`${baseUrl}/rest/v1/fulfillment_action_logs`, {
      method: "POST",
      headers: {
        ...buildServiceHeaders(serviceRoleKey),
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        admin_user_id: null,
        admin_email: null,
        action: "auto_reconcile",
        target_type: "topup_order",
        target_id: order.id,
        order_status_before: order.status,
        supplier_status_before: order.supplier_status,
        order_status_after: order.status,
        supplier_status_after: order.supplier_status,
        ok: false,
        response_code: "reconcile_started",
        response_message: "Status check started.",
        supplier_reference: supplierReference,
        dtone_transaction_id: null,
        safe_response: { code: "reconcile_started" },
      }),
    });
    if (!response.ok) {
      await response.arrayBuffer().catch(() => undefined);
      return { ok: false };
    }
    const rows = (await response.json().catch(() => null)) as Array<{ id?: string }> | null;
    const id = rows?.[0]?.id;
    return id ? { ok: true, id } : { ok: false };
  } catch {
    return { ok: false };
  }
}

async function finishReconcileAudit(
  baseUrl: string,
  serviceRoleKey: string,
  id: string,
  attempt: { code: string; ok: boolean; orderStatus: string; supplierStatus: string; supplierReference: string },
): Promise<{ ok: boolean }> {
  try {
    const response = await fetch(
      `${baseUrl}/rest/v1/fulfillment_action_logs?id=eq.${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: {
          ...buildServiceHeaders(serviceRoleKey),
          Prefer: "return=minimal",
        },
        body: JSON.stringify({
          order_status_after: attempt.orderStatus,
          supplier_status_after: attempt.supplierStatus,
          ok: attempt.ok,
          response_code: attempt.code,
          response_message: attempt.code.slice(0, 500),
          supplier_reference: attempt.supplierReference,
          safe_response: { code: attempt.code },
        }),
      },
    );
    if (!response.ok) {
      await response.arrayBuffer().catch(() => undefined);
      return { ok: false };
    }
    await response.arrayBuffer().catch(() => undefined);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

async function checkPendingSupplierStatus(
  baseUrl: string,
  serviceRoleKey: string,
  targetId: string,
  supplierReference: string,
): Promise<ReconcileCheckResult> {
  const fresh = await fetchTopUpOrderById(baseUrl, serviceRoleKey, targetId);
  const paymentStatus = fresh?.payment_status ?? "paid";
  const orderStatus = fresh?.status ?? "processing";
  const supplierStatus = fresh?.supplier_status ?? "pending";
  if (!fresh || (fresh.supplier_reference?.trim() ?? "") !== supplierReference) {
    return {
      lookupPerformed: false,
      outcome: "finalize_rejected",
      paymentStatus,
      orderStatus,
      supplierStatus,
      supplierReference: fresh?.supplier_reference?.trim() || supplierReference,
    };
  }

  const readiness = await prepareFulfillment(baseUrl, serviceRoleKey, fresh, targetId, "check_status");
  if ("error" in readiness) {
    return {
      lookupPerformed: false,
      outcome: "not_ready",
      paymentStatus: fresh.payment_status,
      orderStatus: fresh.status,
      supplierStatus: fresh.supplier_status,
      supplierReference,
    };
  }

  const live = await runCheckStatusReconciliation(baseUrl, serviceRoleKey, readiness.prepared);
  const after = await fetchTopUpOrderById(baseUrl, serviceRoleKey, targetId);
  const settled = {
    paymentStatus: after?.payment_status ?? fresh.payment_status,
    orderStatus: after?.status ?? fresh.status,
    supplierStatus: after?.supplier_status ?? fresh.supplier_status,
    supplierReference: (after?.supplier_reference ?? fresh.supplier_reference ?? supplierReference).trim(),
  };
  if (!live.ok) {
    const message = live.response.message.toLowerCase();
    let outcome: ReconcileCheckResult["outcome"] = "request_failed";
    if (message.includes("timed out")) {
      outcome = "timeout";
    } else if (live.response.code === "SUPPLIER_REQUEST_NOT_ACCEPTED") {
      outcome = "not_accepted";
    } else if (live.response.code === "SUPPLIER_STATUS_AMBIGUOUS") {
      outcome = "ambiguous";
    } else if (live.response.code === "FULFILLMENT_FINALIZE_FAILED") {
      outcome = "finalize_rejected";
    }
    return { lookupPerformed: true, outcome, ...settled };
  }

  const nextSupplierStatus = live.response.order.supplier_status;
  const outcome: ReconcileCheckResult["outcome"] =
    nextSupplierStatus === "successful" ? "delivered" : nextSupplierStatus === "failed" ? "rejected" : "pending";
  return {
    lookupPerformed: true,
    outcome,
    paymentStatus: settled.paymentStatus,
    orderStatus: live.response.order.status,
    supplierStatus: nextSupplierStatus,
    supplierReference: (live.response.order.supplier_reference ?? settled.supplierReference).trim(),
  };
}

async function recordAutomaticFulfillmentAudit(
  baseUrl: string,
  serviceRoleKey: string,
  input: {
    targetId: string;
    ok: boolean;
    code: string;
    message: string;
    orderStatusBefore: string | null;
    supplierStatusBefore: string | null;
    orderStatusAfter: string | null;
    supplierStatusAfter: string | null;
    supplierReference: string | null;
  },
) {
  try {
    const response = await fetch(`${baseUrl}/rest/v1/fulfillment_action_logs`, {
      method: "POST",
      headers: {
        ...buildServiceHeaders(serviceRoleKey),
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        admin_user_id: null,
        admin_email: null,
        action: "automatic",
        target_type: "topup_order",
        target_id: input.targetId,
        order_status_before: input.orderStatusBefore,
        supplier_status_before: input.supplierStatusBefore,
        order_status_after: input.orderStatusAfter,
        supplier_status_after: input.supplierStatusAfter,
        ok: input.ok,
        response_code: input.code,
        response_message: input.message.slice(0, 500),
        supplier_reference: input.supplierReference,
        dtone_transaction_id: null,
        safe_response: { code: input.code },
      }),
    });
    if (!response.ok) {
      console.error("BOULIO_AUTO_FULFILLMENT audit_failed");
    }
  } catch {
    console.error("BOULIO_AUTO_FULFILLMENT audit_failed");
  }
}

async function runLiveManualFulfillment(
  baseUrl: string,
  serviceRoleKey: string,
  prepared: PreparedFulfillment,
): Promise<
  | { ok: true; response: LiveManualSuccessResponse }
  | { ok: false; httpStatus: number; response: FulfillmentErrorResponse }
> {
  const dtoneConfig = getDtoneConfig();
  if (!dtoneConfig.ok) {
    return {
      ok: false,
      httpStatus: 500,
      response: errorResponse(
        prepared.order.id,
        false,
        "DTONE_NOT_CONFIGURED",
        dtoneConfig.message,
        true,
      ),
    };
  }

  const storedReference = normalizeText(prepared.order.supplier_reference);
  const recoveryCandidate =
    storedReference !== null &&
    (prepared.order.supplier_status === "failed" || prepared.order.supplier_status === "pending");

  let claimedOrder: TopUpOrderRow;
  let previousSupplierReference: string | null = null;

  if (recoveryCandidate) {
    const recovery = await claimSupplierRecovery(
      baseUrl,
      serviceRoleKey,
      prepared,
      dtoneConfig,
      storedReference,
    );
    if (!recovery.ok) {
      return recovery;
    }
    claimedOrder = recovery.row;
    previousSupplierReference = storedReference;
  } else {
    // Atomic claim: this is the single gate that prevents duplicate DT One
    // sends. It only succeeds for a row that is still paid, not_sent, and has
    // no supplier_reference yet, and it stamps supplier_reference with the
    // deterministic external id *before* DT One is ever called. Concurrent or
    // retried calls that lose the claim never reach callDtOne.
    const claim = await claimTopUpFulfillment(
      baseUrl,
      serviceRoleKey,
      prepared.order.id,
      prepared.externalId,
    );

    if (!claim.ok) {
      return {
        ok: false,
        httpStatus: 500,
        response: errorResponse(
          prepared.order.id,
          false,
          "FULFILLMENT_CLAIM_FAILED",
          "Failed to atomically claim this order for fulfillment. No DT One request was sent.",
          true,
        ),
      };
    }

    if (!claim.claimed) {
      const current =
        (await fetchTopUpOrderById(baseUrl, serviceRoleKey, prepared.order.id)) ??
        prepared.order;

      return {
        ok: false,
        httpStatus: 409,
        response: errorResponse(
          prepared.order.id,
          false,
          "FULFILLMENT_ALREADY_CLAIMED",
          `This order is already claimed or resolved (supplier_status=${current.supplier_status}). No new DT One request was sent.`,
          true,
        ),
      };
    }

    claimedOrder = claim.row;
  }

  const outboundPayload = {
    ...prepared.payloadPreview,
    external_id: claimedOrder.supplier_reference ?? prepared.externalId,
  };

  let dtoneResponse;
  try {
    dtoneResponse = await callDtOne(outboundPayload, dtoneConfig);
  } catch (error) {
    // Ambiguous outcome: we don't know if DT One received the request. Leave
    // the order in 'pending' (not 'failed') with the claimed reference
    // intact so an admin can reconcile it via check_status instead of it
    // being either silently marked failed or stuck in 'processing' forever.
    const finalize = await finalizeTopUpFulfillment(baseUrl, serviceRoleKey, claimedOrder.id, {
      supplier_status: "pending",
      status: "processing",
      supplier_reference: claimedOrder.supplier_reference,
    });

    if (!finalize.ok || !finalize.finalized) {
      return buildFinalizeFailureResponse(prepared.order.id, true);
    }

    return {
      ok: false,
      httpStatus: 502,
      response: errorResponse(
        prepared.order.id,
        false,
        "FULFILLMENT_UNCONFIRMED",
        `DT One request could not be confirmed (${getSafeErrorMessage(error)}). Order was claimed and left pending; use Check Status to reconcile before retrying.`,
        true,
      ),
    };
  }

  if (!dtoneResponse.ok) {
    if (hasDtOneErrorCode(dtoneResponse.body, DTONE_EXTERNAL_ID_ALREADY_USED_CODE)) {
      const finalize = await finalizeTopUpFulfillment(baseUrl, serviceRoleKey, claimedOrder.id, {
        supplier_status: "pending",
        status: "processing",
        supplier_reference: claimedOrder.supplier_reference,
      });
      if (!finalize.ok || !finalize.finalized) {
        return buildFinalizeFailureResponse(prepared.order.id, true);
      }
      return {
        ok: false,
        httpStatus: 409,
        response: errorResponse(
          prepared.order.id,
          false,
          "SUPPLIER_REFERENCE_ALREADY_USED",
          "DT One already has a transaction for this supplier reference. No additional transaction was created. Use Check Status to reconcile it.",
          true,
          {
            previous_supplier_reference: previousSupplierReference,
            supplier_evidence: "external_id_already_used",
          },
        ),
      };
    }

    const finalize = await finalizeTopUpFulfillment(baseUrl, serviceRoleKey, claimedOrder.id, {
      supplier_status: "failed",
      status: "failed",
      supplier_reference: claimedOrder.supplier_reference,
    });

    if (!finalize.ok || !finalize.finalized) {
      return buildFinalizeFailureResponse(prepared.order.id, true);
    }

    return {
      ok: false,
      httpStatus: dtoneResponse.httpStatus,
      response: errorResponse(
        prepared.order.id,
        false,
        "DTONE_HTTP_ERROR",
        "DT One returned an HTTP error response.",
        true,
        {
          dtone_status: dtoneResponse.httpStatus,
          dtone_body_excerpt: truncateSafe(dtoneResponse.rawText, 500),
          dtone_endpoint: dtoneResponse.endpoint,
        },
      ),
    };
  }

  if (!dtoneResponse.body) {
    // 2xx but unreadable body: DT One likely accepted the request, so this
    // is ambiguous rather than a confirmed failure. Leave it pending for
    // check_status reconciliation, same as the network-error branch above.
    const finalize = await finalizeTopUpFulfillment(baseUrl, serviceRoleKey, claimedOrder.id, {
      supplier_status: "pending",
      status: "processing",
      supplier_reference: claimedOrder.supplier_reference,
    });

    if (!finalize.ok || !finalize.finalized) {
      return buildFinalizeFailureResponse(prepared.order.id, true);
    }

    return {
      ok: false,
      httpStatus: 502,
      response: errorResponse(
        prepared.order.id,
        false,
        "DTONE_INVALID_RESPONSE",
        "DT One returned an invalid JSON response. Order was claimed and left pending; use Check Status to reconcile before retrying.",
        true,
        {
          dtone_status: dtoneResponse.httpStatus,
          dtone_response_excerpt: truncateSafe(dtoneResponse.rawText, 500),
          dtone_endpoint: dtoneResponse.endpoint,
        },
      ),
    };
  }

  const summary = summarizeDtOneResponse(dtoneResponse);
  const supplierReference = claimedOrder.supplier_reference ?? prepared.externalId;

  if (summary.outcome === "success") {
    const finalize = await finalizeTopUpFulfillment(baseUrl, serviceRoleKey, claimedOrder.id, {
      supplier_status: "successful",
      status: "completed",
      supplier_reference: supplierReference,
    });

    if (!finalize.ok || !finalize.finalized) {
      return buildFinalizeFailureResponse(prepared.order.id, true);
    }

    return {
      ok: true,
      response: {
        ok: true,
        dry_run: false,
        live_manual: true,
        ready_for_fulfillment: true,
        target_type: "topup_order",
        target_id: prepared.order.id,
        order: {
          id: prepared.order.id,
          carrier: prepared.order.carrier,
          recipient_phone: prepared.recipientPhone,
          product_name: prepared.order.product_name,
          amount_usd: toMoneyString(prepared.order.amount_usd),
          service_fee_usd: toMoneyString(prepared.order.service_fee_usd),
          total_usd: toMoneyString(prepared.order.total_usd),
          status: "completed",
          supplier_status: "successful",
          supplier_reference: supplierReference,
        },
        dtone_payload: outboundPayload,
        dtone_response: summary.safeResponse,
        message:
          "DT One returned confirmed success. Order was marked completed.",
      },
    };
  }

  if (summary.outcome === "pending") {
    const finalize = await finalizeTopUpFulfillment(baseUrl, serviceRoleKey, claimedOrder.id, {
      supplier_status: "pending",
      status: "processing",
      supplier_reference: supplierReference,
    });

    if (!finalize.ok || !finalize.finalized) {
      return buildFinalizeFailureResponse(prepared.order.id, true);
    }

    return {
      ok: true,
      response: {
        ok: true,
        dry_run: false,
        live_manual: true,
        ready_for_fulfillment: true,
        target_type: "topup_order",
        target_id: prepared.order.id,
        order: {
          id: prepared.order.id,
          carrier: prepared.order.carrier,
          recipient_phone: prepared.recipientPhone,
          product_name: prepared.order.product_name,
          amount_usd: toMoneyString(prepared.order.amount_usd),
          service_fee_usd: toMoneyString(prepared.order.service_fee_usd),
          total_usd: toMoneyString(prepared.order.total_usd),
          status: "processing",
          supplier_status: "pending",
          supplier_reference: supplierReference,
        },
        dtone_payload: outboundPayload,
        dtone_response: summary.safeResponse,
        message:
          "DT One returned a pending response. Order remains processing.",
      },
    };
  }

  const finalize = await finalizeTopUpFulfillment(baseUrl, serviceRoleKey, claimedOrder.id, {
    supplier_status: "failed",
    status: "failed",
    supplier_reference: supplierReference,
  });

  if (!finalize.ok || !finalize.finalized) {
    return buildFinalizeFailureResponse(prepared.order.id, true);
  }

  return {
    ok: false,
    httpStatus: summary.httpStatus >= 400 ? summary.httpStatus : 502,
    response: errorResponse(
      prepared.order.id,
      false,
      "DTONE_REQUEST_FAILED",
      summary.message ?? "DT One rejected the manual fulfillment request.",
      true,
    ),
  };
}

function buildFinalizeFailureResponse(
  targetId: string,
  liveManual: boolean,
): { ok: false; httpStatus: number; response: FulfillmentErrorResponse } {
  return {
    ok: false,
    httpStatus: 500,
    response: errorResponse(
      targetId,
      false,
      "FULFILLMENT_FINALIZE_FAILED",
      "The supplier call completed but the database could not be updated to reflect it. This requires manual review before any retry.",
      liveManual,
    ),
  };
}

async function runCheckStatusReconciliation(
  baseUrl: string,
  serviceRoleKey: string,
  prepared: PreparedFulfillment,
): Promise<
  | { ok: true; response: CheckStatusSuccessResponse }
  | { ok: false; httpStatus: number; response: FulfillmentErrorResponse }
> {
  const dtoneConfig = getDtoneConfig();
  if (!dtoneConfig.ok) {
    return {
      ok: false,
      httpStatus: 500,
      response: errorResponse(
        prepared.order.id,
        false,
        "DTONE_NOT_CONFIGURED",
        dtoneConfig.message,
        true,
      ),
    };
  }

  const lookupReference = normalizeText(prepared.order.supplier_reference);
  if (!lookupReference) {
    return {
      ok: false,
      httpStatus: 409,
      response: errorResponse(
        prepared.order.id,
        false,
        "FULFILLMENT_NOT_READY",
        "Status check requires an existing supplier reference.",
        true,
      ),
    };
  }

  const lookedUp = await lookupSupplier(lookupReference, dtoneConfig);
  if (!lookedUp.ok) {
    return {
      ok: false,
      httpStatus: 502,
      response: errorResponse(
        prepared.order.id,
        false,
        "DTONE_REQUEST_FAILED",
        lookedUp.message,
        true,
      ),
    };
  }

  const lookup = lookedUp.lookup;
  const evidence = supplierEvidence(lookup);
  if (lookup.kind === "not_accepted") {
    return {
      ok: false,
      httpStatus: 409,
      response: errorResponse(
        prepared.order.id,
        false,
        "SUPPLIER_REQUEST_NOT_ACCEPTED",
        "DT One has no transaction for this supplier reference. No new transaction was sent.",
        true,
        {
          dtone_status: lookedUp.httpStatus,
          dtone_endpoint: lookedUp.endpoint,
          dtone_external_id: lookupReference,
          supplier_evidence: evidence,
          previous_supplier_reference: lookupReference,
        },
      ),
    };
  }

  if (lookup.kind !== "transaction") {
    return {
      ok: false,
      httpStatus: 409,
      response: errorResponse(
        prepared.order.id,
        false,
        "SUPPLIER_STATUS_AMBIGUOUS",
        "DT One did not prove whether this supplier reference was accepted. No new transaction was sent.",
        true,
        {
          dtone_status: lookedUp.httpStatus,
          dtone_body_excerpt: truncateSafe(lookedUp.rawText, 500),
          dtone_endpoint: lookedUp.endpoint,
          dtone_external_id: lookupReference,
          supplier_evidence: evidence,
          previous_supplier_reference: lookupReference,
        },
      ),
    };
  }

  const update = reconciliationUpdate(lookup);
  if (!update.update) {
    return {
      ok: false,
      httpStatus: 409,
      response: errorResponse(
        prepared.order.id,
        false,
        "SUPPLIER_STATUS_AMBIGUOUS",
        "DT One returned a transaction status that cannot be reconciled. No new transaction was sent.",
        true,
        {
          dtone_status: lookedUp.httpStatus,
          dtone_endpoint: lookedUp.endpoint,
          dtone_external_id: lookupReference,
          dtone_transaction_id: lookup.transactionId,
          dtone_status_summary: lookup.statusSummary,
          supplier_evidence: evidence,
          previous_supplier_reference: lookupReference,
        },
      ),
    };
  }

  const finalize = await finalizeTopUpFulfillment(baseUrl, serviceRoleKey, prepared.order.id, {
    supplier_status: update.supplierStatus,
    status: update.orderStatus,
    supplier_reference: lookupReference,
  });
  if (!finalize.ok || !finalize.finalized) {
    return buildFinalizeFailureResponse(prepared.order.id, false);
  }

  const storedReference = finalize.row.supplier_reference ?? lookupReference;
  return {
    ok: true,
    response: {
      ok: true,
      dry_run: false,
      check_status: true,
      ready_for_fulfillment: true,
      target_type: "topup_order",
      target_id: prepared.order.id,
      order: {
        id: prepared.order.id,
        carrier: prepared.order.carrier,
        recipient_phone: prepared.recipientPhone,
        product_name: prepared.order.product_name,
        amount_usd: toMoneyString(prepared.order.amount_usd),
        service_fee_usd: toMoneyString(prepared.order.service_fee_usd),
        total_usd: toMoneyString(prepared.order.total_usd),
        status: update.orderStatus,
        supplier_status: update.supplierStatus,
        supplier_reference: storedReference,
      },
      dtone_status: lookedUp.httpStatus,
      dtone_transaction_id: lookup.transactionId,
      dtone_external_id: lookup.externalId,
      dtone_status_summary: lookup.statusSummary,
      supplier_evidence: evidence,
      message: reconciliationMessage(lookup),
    },
  };
}

function validateTopUpOrderReadiness(order: TopUpOrderRow, mode: FulfillmentMode) {
  const decision = fulfillmentPreparationDecision(order, mode);
  if (!decision.ready) {
    return {
      httpStatus: 409,
      code: "FULFILLMENT_NOT_READY" as const,
      message: decision.message,
      readyForFulfillment: false,
    };
  }

  return {
    httpStatus: 200,
    code: "FULFILLMENT_NOT_READY" as const,
    message: "Top-up order is ready for fulfillment.",
    readyForFulfillment: true,
  };
}

function validateProductMapping(
  product: TopUpProductRow | null,
  expected: {
    expectedProductId: string;
    carrier: string;
    productType: string;
    productName: string;
    amountUsd: number;
  },
):
  | {
      httpStatus: number;
      code: FulfillmentErrorCode;
      message: string;
      readyForFulfillment: false;
    }
  | {
      httpStatus: number;
      code: "FULFILLMENT_NOT_READY";
      message: string;
      readyForFulfillment: true;
      product: TopUpProductRow;
    } {
  if (!product) {
    return {
      httpStatus: 409,
      code: "PRODUCT_NOT_MAPPED",
      message: "Product not mapped.",
      readyForFulfillment: false,
    };
  }

  const provider = normalizeText(product.external_provider);
  const externalProductId = normalizeText(product.external_product_id);
  const mappedCarrier = normalizeText(product.carrier);
  const mappedProductType = normalizeText(product.product_type);
  const mappedName = normalizeText(product.name);
  const mappedAmount = Number(product.amount_usd);
  const usesRangedSourceAmount =
    product.external_product_metadata?.fulfillment_mode ===
    "ranged_source_amount";
  const isActive = product.active === true;
  const mappingExists =
    isActive && provider === "dtone" && Boolean(externalProductId);

  if (!mappingExists) {
    return {
      httpStatus: 409,
      code: "PRODUCT_NOT_MAPPED",
      message: "Product not mapped.",
      readyForFulfillment: false,
    };
  }

  const mappingMatches =
    product.id === expected.expectedProductId &&
    mappedCarrier === expected.carrier &&
    mappedProductType === expected.productType &&
    mappedName === expected.productName &&
    Number.isFinite(mappedAmount) &&
    mappedAmount === expected.amountUsd &&
    (!usesRangedSourceAmount ||
      (Number.isFinite(expected.amountUsd) && expected.amountUsd > 0)) &&
    (expected.productType !== "data" ||
      normalizeText(product.bundle_label) !== null);

  if (!mappingMatches) {
    return {
      httpStatus: 409,
      code: "INVALID_PRODUCT_MAPPING",
      message: "Product mapping is invalid.",
      readyForFulfillment: false,
    };
  }

  return {
    httpStatus: 200,
    code: "FULFILLMENT_NOT_READY",
    message: "Product mapping is valid.",
    readyForFulfillment: true,
    product,
  };
}

async function fetchTopUpOrderById(
  baseUrl: string,
  serviceRoleKey: string,
  orderId: string,
) {
  const response = await fetch(
    `${baseUrl}/rest/v1/topup_orders?id=eq.${encodeURIComponent(
      orderId,
    )}&select=id,created_at,paid_at,product_id,carrier,product_type,product_name,recipient_phone,amount_usd,service_fee_usd,total_usd,status,payment_status,refunded_amount_usd,supplier_status,supplier_reference,updated_at&limit=1`,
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

async function fetchProductById(
  baseUrl: string,
  serviceRoleKey: string,
  productId: string,
) {
  const response = await fetch(
    `${baseUrl}/rest/v1/topup_products?id=eq.${encodeURIComponent(
      productId,
    )}&select=id,carrier,product_type,name,bundle_label,amount_usd,active,external_provider,external_product_id,external_product_metadata&limit=1`,
    {
      headers: buildServiceHeaders(serviceRoleKey),
    },
  );

  if (!response.ok) {
    return null;
  }

  const rows = (await response.json().catch(() => [])) as TopUpProductRow[];
  return rows[0] ?? null;
}

function buildDtOnePayloadPreview(
  product: TopUpProductRow,
  recipientPhone: string,
  externalId: string,
  amountUsd: number,
): PreparedFulfillment["payloadPreview"] {
  // Future phase: this preview should remain the single source of truth for
  // the live DT One request body.
  if (
    product.external_product_metadata?.fulfillment_mode ===
    "ranged_source_amount"
  ) {
    return {
      product_id: normalizeText(product.external_product_id) ?? "",
      credit_party_identifier: {
        mobile_number: recipientPhone,
      },
      external_id: externalId,
      calculation_mode: "SOURCE_AMOUNT",
      source: {
        unit_type: "CURRENCY",
        unit: "USD",
        amount: amountUsd,
      },
      auto_confirm: true,
    };
  }

  return {
    product_id: normalizeText(product.external_product_id) ?? "",
    credit_party_identifier: {
      mobile_number: recipientPhone,
    },
    external_id: externalId,
    auto_confirm: true as const,
  };
}

function buildExternalId(orderId: string) {
  return `bt_${orderId.replace(/-/g, "")}`;
}

function buildDtOneMobileNumber(recipientPhone: string) {
  return `+${recipientPhone}`;
}

function normalizeRecipientPhoneForDtOne(phone: string) {
  const digits = phone.replace(/\D/g, "");

  if (!digits) {
    return null;
  }

  if (digits.length === 11 && digits.startsWith("509")) {
    return digits;
  }

  if (digits.length === 8) {
    return `509${digits}`;
  }

  return null;
}

function normalizeText(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function toMoneyString(value: number | string) {
  return Number(value).toFixed(2);
}

function buildServiceHeaders(serviceRoleKey: string) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string>,
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      ...JSON_HEADERS,
    },
  });
}

function errorResponse(
  targetId: string,
  dryRun: boolean,
  code: FulfillmentErrorCode,
  message: string,
  liveManual = false,
  details: LiveManualFailureDetails = {},
): FulfillmentErrorResponse {
  return {
    ok: false,
    dry_run: dryRun,
    ...(liveManual ? { live_manual: true as const } : {}),
    ready_for_fulfillment: false,
    code,
    message,
    target_type: "topup_order",
    target_id: targetId,
    ...details,
  };
}

function getDtoneConfig() {
  const baseUrl = normalizeUrlBase(Deno.env.get("DTONE_API_BASE_URL"));
  const username = Deno.env.get("DTONE_API_USERNAME")?.trim();
  const password = Deno.env.get("DTONE_API_PASSWORD")?.trim();
  const transactionsPath = normalizeUrlPath(
    Deno.env.get("DTONE_TRANSACTIONS_PATH"),
    "/transactions",
  );
  const transactionLookupPath = normalizeUrlPath(
    Deno.env.get("DTONE_TRANSACTION_LOOKUP_PATH"),
    "/transactions",
  );

  if (!baseUrl || !username || !password) {
    return {
      ok: false as const,
      message: "DT One live fulfillment is not configured.",
    };
  }

  return {
    ok: true as const,
    baseUrl,
    username,
    password,
    transactionsPath,
    transactionLookupPath,
  };
}

async function callDtOne(
  payload: PreparedFulfillment["payloadPreview"],
  config: DtOneConfigOk,
) {
  const controller = new AbortController();
  const endpoint = buildUrl(config.baseUrl, config.transactionsPath);
  const timeoutId = setTimeout(
    () => controller.abort("DT One request timed out after 20 seconds."),
    20_000,
  );

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: buildBasicAuthHeader(config.username, config.password),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const rawText = await response.text().catch(() => "");
    const parsedBody = parseJsonRecord(rawText);

    return {
      httpStatus: response.status,
      ok: response.ok,
      body: parsedBody,
      rawText,
      endpoint,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function callDtOneStatusLookup(
  lookupReference: string,
  config: DtOneConfigOk,
) {
  const controller = new AbortController();
  const endpoint = buildUrlWithQuery(
    config.baseUrl,
    config.transactionLookupPath,
    `external_id=${encodeURIComponent(lookupReference)}`,
  );
  const timeoutId = setTimeout(
    () => controller.abort("DT One request timed out after 20 seconds."),
    20_000,
  );

  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: buildBasicAuthHeader(config.username, config.password),
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    const rawText = await response.text().catch(() => "");
    const parsedBody = parseJsonValue(rawText);
    const totalHeader = response.headers.get("x-total");
    let totalCount: number | null = null;
    let totalHeaderInvalid = false;
    if (totalHeader !== null && totalHeader.trim() !== "") {
      if (/^\d+$/.test(totalHeader.trim())) {
        totalCount = Number(totalHeader.trim());
      } else {
        totalHeaderInvalid = true;
      }
    }

    return {
      httpStatus: response.status,
      ok: response.ok,
      body: parsedBody,
      rawText,
      endpoint,
      totalCount,
      totalHeaderInvalid,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

function buildBasicAuthHeader(username: string, password: string) {
  const encoded = btoa(`${username}:${password}`);
  return `Basic ${encoded}`;
}

function parseJsonRecord(value: string): Record<string, unknown> | null {
  if (!value.trim()) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }

    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseJsonValue(value: string): unknown | null {
  if (!value.trim()) {
    return null;
  }

  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function normalizeUrlBase(value: string | undefined | null) {
  const trimmed = value?.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const url = new URL(trimmed);
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

function normalizeUrlPath(
  value: string | undefined | null,
  fallback: string,
) {
  const trimmed = value?.trim() || fallback;
  const withoutLeading = trimmed.replace(/^\/+/, "");
  const withoutTrailing = withoutLeading.replace(/\/+$/, "");
  return `/${withoutTrailing}`;
}

function buildUrl(baseUrl: string, path: string) {
  return `${baseUrl}${path}`;
}

function buildUrlWithQuery(baseUrl: string, path: string, query: string) {
  return `${baseUrl}${path}?${query}`;
}

function summarizeDtOneResponse(result: {
  httpStatus: number;
  ok: boolean;
  body: Record<string, unknown> | null;
}) {
  const status = firstString(result.body, [
    "status",
    "state",
    "transaction_status",
    "fulfillment_status",
  ]);
  const reference = firstString(result.body, [
    "id",
    "reference",
    "transaction_id",
    "external_id",
  ]);
  const message = firstString(result.body, [
    "message",
    "detail",
    "error",
    "description",
  ]);
  const successHint =
    firstBoolean(result.body, ["success", "ok"]) === true ||
    normalizeText(status)?.toLowerCase() === "successful" ||
    normalizeText(status)?.toLowerCase() === "success" ||
    normalizeText(status)?.toLowerCase() === "completed";
  const pendingHint =
    normalizeText(status)?.toLowerCase() === "pending" ||
    normalizeText(status)?.toLowerCase() === "processing" ||
    normalizeText(status)?.toLowerCase() === "queued";
  const failureHint =
    !result.ok ||
    normalizeText(status)?.toLowerCase() === "failed" ||
    normalizeText(status)?.toLowerCase() === "error" ||
    normalizeText(status)?.toLowerCase() === "rejected" ||
    normalizeText(status)?.toLowerCase() === "declined";

  let outcome: "success" | "pending" | "failed";
  if (successHint) {
    outcome = "success";
  } else if (pendingHint) {
    outcome = "pending";
  } else if (failureHint) {
    outcome = "failed";
  } else if (result.httpStatus >= 200 && result.httpStatus < 300) {
    outcome = "pending";
  } else {
    outcome = "failed";
  }

  return {
    outcome,
    httpStatus: result.httpStatus,
    reference,
    message:
      message ??
      (result.ok
        ? "DT One returned an unclassified response."
        : "DT One request failed."),
    safeResponse: {
      http_status: result.httpStatus,
      status: status ?? null,
      reference,
    },
  };
}

function truncateSafe(value: string | null | undefined, maxLength: number) {
  const text = value?.trim() ?? "";
  if (!text) {
    return null;
  }

  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}...`;
}

function getSafeErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return truncateSafe(error.message, 200) ?? "DT One request failed.";
  }

  if (typeof error === "string" && error.trim()) {
    return truncateSafe(error, 200) ?? "DT One request failed.";
  }

  return "DT One request failed.";
}

function firstString(value: Record<string, unknown> | null, keys: string[]) {
  if (!value) {
    return null;
  }

  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }

  return null;
}

function firstBoolean(value: Record<string, unknown> | null, keys: string[]) {
  if (!value) {
    return null;
  }

  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "boolean") {
      return candidate;
    }
  }

  return null;
}

async function lookupSupplier(externalId: string, config: DtOneConfigOk) {
  try {
    const response = await callDtOneStatusLookup(externalId, config);
    return {
      ok: true as const,
      httpStatus: response.httpStatus,
      endpoint: response.endpoint,
      rawText: response.rawText,
      lookup: interpretSupplierLookup({
        httpStatus: response.httpStatus,
        body: response.body,
        totalCount: response.totalCount,
        totalHeaderInvalid: response.totalHeaderInvalid,
        externalId,
      }),
    };
  } catch (error) {
    return { ok: false as const, message: getSafeErrorMessage(error) };
  }
}

function supplierEvidence(lookup: SupplierLookup) {
  if (lookup.kind === "transaction") {
    return lookup.disposition;
  }
  if (lookup.kind === "not_accepted") {
    return lookup.reason;
  }
  return lookup.reason;
}

function reconciliationMessage(lookup: Extract<SupplierLookup, { kind: "transaction" }>) {
  if (lookup.disposition === "delivered") {
    return "DT One transaction is completed. Order was marked completed. No new transaction was sent.";
  }
  if (lookup.disposition === "in_progress") {
    return "DT One transaction is still in progress. No new transaction was sent.";
  }
  if (lookup.disposition === "reversed") {
    return "DT One reversed a previously completed transaction. No new transaction was sent.";
  }
  return "DT One rejected this transaction. No new transaction was sent.";
}

async function claimSupplierRecovery(
  baseUrl: string,
  serviceRoleKey: string,
  prepared: PreparedFulfillment,
  dtoneConfig: DtOneConfigOk,
  storedReference: string,
): Promise<
  | { ok: true; row: TopUpOrderRow }
  | { ok: false; httpStatus: number; response: FulfillmentErrorResponse }
> {
  const lookedUp = await lookupSupplier(storedReference, dtoneConfig);
  if (!lookedUp.ok) {
    return {
      ok: false,
      httpStatus: 502,
      response: errorResponse(
        prepared.order.id,
        false,
        "SUPPLIER_STATUS_AMBIGUOUS",
        "The supplier lookup failed, so no new transaction was sent.",
        true,
        { previous_supplier_reference: storedReference, supplier_evidence: "lookup_failed" },
      ),
    };
  }

  const decision = supplierRetryDecision(lookedUp.lookup);
  if (!decision.retry) {
    return {
      ok: false,
      httpStatus: 409,
      response: errorResponse(
        prepared.order.id,
        false,
        "SUPPLIER_RETRY_BLOCKED",
        "Supplier evidence does not allow another transaction. Use Check Status to reconcile. No new transaction was sent.",
        true,
        {
          dtone_status: lookedUp.httpStatus,
          dtone_endpoint: lookedUp.endpoint,
          dtone_external_id: storedReference,
          supplier_evidence: supplierEvidence(lookedUp.lookup),
          previous_supplier_reference: storedReference,
        },
      ),
    };
  }

  const nextReference =
    decision.reference === "keep"
      ? storedReference
      : nextRejectedSupplierReference(prepared.order.id, storedReference);
  if (!nextReference) {
    return {
      ok: false,
      httpStatus: 409,
      response: errorResponse(
        prepared.order.id,
        false,
        "SUPPLIER_RETRY_BLOCKED",
        "The existing supplier reference cannot be replaced safely. No new transaction was sent.",
        true,
        {
          supplier_evidence: supplierEvidence(lookedUp.lookup),
          previous_supplier_reference: storedReference,
        },
      ),
    };
  }

  const claim = await recoverTopUpFulfillment(
    baseUrl,
    serviceRoleKey,
    prepared.order.id,
    storedReference,
    nextReference,
  );
  if (!claim.ok) {
    return {
      ok: false,
      httpStatus: 500,
      response: errorResponse(
        prepared.order.id,
        false,
        "FULFILLMENT_CLAIM_FAILED",
        "Failed to claim this paid order for recovery. No DT One request was sent.",
        true,
        { previous_supplier_reference: storedReference },
      ),
    };
  }
  if (!claim.claimed) {
    return {
      ok: false,
      httpStatus: 409,
      response: errorResponse(
        prepared.order.id,
        false,
        "FULFILLMENT_ALREADY_CLAIMED",
        "Another recovery attempt already claimed this order. No additional DT One request was sent.",
        true,
        { previous_supplier_reference: storedReference },
      ),
    };
  }

  return { ok: true, row: claim.row };
}

type ClaimResult =
  | { ok: true; claimed: true; row: TopUpOrderRow }
  | { ok: true; claimed: false }
  | { ok: false };

// Atomically claims a paid, never-attempted order via the
// claim_topup_fulfillment RPC. Zero rows returned means someone else
// already claimed it (or it's no longer eligible) -- this is the sole gate
// that prevents duplicate DT One sends, so it must run and be checked
// before callDtOne is ever invoked.
async function claimTopUpFulfillment(
  baseUrl: string,
  serviceRoleKey: string,
  orderId: string,
  supplierReference: string,
): Promise<ClaimResult> {
  try {
    const response = await fetch(`${baseUrl}/rest/v1/rpc/claim_topup_fulfillment`, {
      method: "POST",
      headers: buildServiceHeaders(serviceRoleKey),
      body: JSON.stringify({
        p_order_id: orderId,
        p_supplier_reference: supplierReference,
      }),
    });

    if (!response.ok) {
      return { ok: false };
    }

    const rows = (await response.json().catch(() => null)) as TopUpOrderRow[] | null;
    if (!rows) {
      return { ok: false };
    }

    if (rows.length === 0) {
      return { ok: true, claimed: false };
    }

    return { ok: true, claimed: true, row: rows[0] };
  } catch {
    return { ok: false };
  }
}

async function recoverTopUpFulfillment(
  baseUrl: string,
  serviceRoleKey: string,
  orderId: string,
  expectedSupplierReference: string,
  nextSupplierReference: string,
): Promise<ClaimResult> {
  try {
    const response = await fetch(`${baseUrl}/rest/v1/rpc/recover_topup_fulfillment`, {
      method: "POST",
      headers: buildServiceHeaders(serviceRoleKey),
      body: JSON.stringify({
        p_order_id: orderId,
        p_expected_supplier_reference: expectedSupplierReference,
        p_next_supplier_reference: nextSupplierReference,
      }),
    });

    if (!response.ok) {
      return { ok: false };
    }

    const rows = (await response.json().catch(() => null)) as TopUpOrderRow[] | null;
    if (!rows) {
      return { ok: false };
    }
    if (rows.length === 0) {
      return { ok: true, claimed: false };
    }
    return { ok: true, claimed: true, row: rows[0] };
  } catch {
    return { ok: false };
  }
}

type FinalizeResult =
  | { ok: true; finalized: true; row: TopUpOrderRow }
  | { ok: true; finalized: false }
  | { ok: false };

// Finalizes a claimed (or still-unconfirmed) fulfillment attempt via the
// finalize_topup_fulfillment RPC. Zero rows returned means the row was
// already resolved by a concurrent/earlier call -- callers must treat this
// as a failure to persist, not silently report success to the admin.
async function finalizeTopUpFulfillment(
  baseUrl: string,
  serviceRoleKey: string,
  orderId: string,
  patch: {
    supplier_status: "pending" | "successful" | "failed";
    status: "processing" | "completed" | "failed";
    supplier_reference: string | null;
  },
): Promise<FinalizeResult> {
  try {
    const response = await fetch(`${baseUrl}/rest/v1/rpc/finalize_topup_fulfillment`, {
      method: "POST",
      headers: buildServiceHeaders(serviceRoleKey),
      body: JSON.stringify({
        p_order_id: orderId,
        p_supplier_status: patch.supplier_status,
        p_status: patch.status,
        p_supplier_reference: patch.supplier_reference,
      }),
    });

    if (!response.ok) {
      return { ok: false };
    }

    const rows = (await response.json().catch(() => null)) as TopUpOrderRow[] | null;
    if (!rows) {
      return { ok: false };
    }

    if (rows.length === 0) {
      return { ok: true, finalized: false };
    }

    return { ok: true, finalized: true, row: rows[0] };
  } catch {
    return { ok: false };
  }
}
