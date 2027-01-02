import {
  executeRangedAuthorization,
  type PreparedRangedAuthorization,
} from "../_shared/commercialRangedAuthorization.ts";

import {
  recoverRangedExecution,
  type RangedRecoveryContext,
} from "../_shared/commercialRangedRecovery.ts";

import {
  executeRangedCancellation,
  type PreparedRangedCancellation,
} from "../_shared/commercialRangedCancellation.ts";

import {
  executeRangedConfirmation,
  type PreparedRangedConfirmation,
} from "../_shared/commercialRangedConfirmation.ts";

import {
  createCommercialRangedDtoneClient,
} from "../_shared/commercialRangedDtone.ts";

import {
  getCommercialDtoneConfig,
} from "../_shared/commercialDtoneConfig.ts";

import {
  lookupCommercialDtone,
} from "../_shared/commercialDtoneClient.ts";

import {
  interpretSupplierLookup,
} from "../_shared/supplierRecovery.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(value: unknown): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

function cents(value: unknown): value is number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) && value > 0;
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function failure(status: number, code: string) {
  return json(status, { ok: false, code });
}

class RpcError extends Error {}

const businessErrors: Record<string, number> = {
  COMMERCIAL_SELLER_REQUIRED: 403,
  RANGED_SUPPLIER_ID_UNAVAILABLE: 409,
  INVALID_RANGED_AUTHORIZATION_STATE: 409,

  COMMERCIAL_AGENT_UNAVAILABLE: 403,
  COMMERCIAL_RANGED_SALES_DISABLED: 503,
  COMMERCIAL_SALES_NOT_ENABLED: 503,
  COMMERCIAL_PRICE_CHANGED: 409,
  RANGED_PRODUCT_UNAVAILABLE: 409,
  RANGED_SOURCE_AMOUNT_OUT_OF_RANGE: 400,
  RANGED_AUTHORIZATION_NOT_AVAILABLE: 409,
  COMMERCIAL_REQUEST_ID_CONFLICT: 409,
  RANGED_REQUEST_ID_CONFLICT: 409,
  TRANSACTION_IDEMPOTENCY_CONFLICT: 409,
  COMMERCIAL_WALLET_NOT_FOUND: 409,
  INSUFFICIENT_AVAILABLE_CREDIT: 409,
  COMMERCIAL_DISPUTE_RESTRICTION: 409,
  OUTSTANDING_BUSINESS_DEFICIT: 409,
  OUTSTANDING_WALLET_DEFICIT: 409,
};

export async function handleCommercialRangedSale(request: Request) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  if (request.method !== "POST") {
    return failure(405, "METHOD_NOT_ALLOWED");
  }

  const baseUrl = Deno.env.get("SUPABASE_URL")
    ?.trim().replace(/\/+$/, "");

  const serviceKey =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();

  if (!baseUrl || !serviceKey) {
    return failure(503, "SERVICE_UNAVAILABLE");
  }

  const token = request.headers.get("Authorization")
    ?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();

  if (!token) {
    return failure(401, "AUTHENTICATION_REQUIRED");
  }

  try {
    const auth = await fetch(`${baseUrl}/auth/v1/user`, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${token}`,
      },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });

    if (!auth.ok) {
      return [401, 403].includes(auth.status)
        ? failure(401, "INVALID_SESSION")
        : failure(503, "AUTHENTICATION_UNAVAILABLE");
    }

    const user = await auth.json();

    if (!uuid(user?.id)) {
      return failure(401, "INVALID_SESSION");
    }

    const userId = user.id;

    let body: Record<string, unknown>;

    try {
      const value = await request.json();

      if (!value || typeof value !== "object" ||
          Array.isArray(value)) {
        return failure(400, "INVALID_REQUEST");
      }

      body = value;
    } catch {
      return failure(400, "INVALID_JSON");
    }

    const serviceHeaders = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    };

    async function rpc(name: string, parameters: object) {
      const response = await fetch(
        `${baseUrl}/rest/v1/rpc/${name}`,
        {
          method: "POST",
          headers: serviceHeaders,
          body: JSON.stringify(parameters),
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        }
      );

      if (!response.ok) {
        const error = await response.json().catch(() => null);

        throw new RpcError(
          typeof error?.message === "string"
            ? error.message
            : "COMMERCIAL_RPC_FAILED"
        );
      }

      return await response.json();
    }

    async function getQuote(authorizationId: string) {
      return await rpc("commercial_get_ranged_quote", {
        p_user_id: userId,
        p_authorization_id: authorizationId,
      });
    }

    // Existing quote retrieval never contacts the supplier.
    if (body.action === "quote") {
      if (!uuid(body.authorization_id)) {
        return failure(400, "INVALID_AUTHORIZATION_ID");
      }

      return json(200, {
        ok: true,
        quote: await getQuote(body.authorization_id),
      });
    }

    // Recovery checks existing supplier transactions only.
    // It must remain available when new sales are disabled.
    if (body.action === "recover") {
      if (!uuid(body.authorization_id)) {
        return failure(400, "INVALID_AUTHORIZATION_ID");
      }

      const context = await rpc(
        "commercial_get_ranged_recovery_context",
        {
          p_user_id: userId,
          p_authorization_id: body.authorization_id,
        }
      ) as RangedRecoveryContext;

      if (
        !context ||
        context.authorization_id !== body.authorization_id ||
        (
          context.supplier_environment !== "production" &&
          context.supplier_environment !== "preproduction"
        )
      ) {
        throw new Error("INVALID_RECOVERY_CONTEXT");
      }

      const recoveryEnvironment = context.supplier_environment;

      const result = await recoverRangedExecution(
        context,
        {
          lookup: reference =>
            lookupCommercialDtone(reference, recoveryEnvironment),

          recordQuote: async quote => {
            const saved = await rpc(
              "commercial_record_ranged_authorization",
              {
                p_authorization_id: context.authorization_id,
                p_external_reference:
                  context.supplier_external_reference,
                p_environment: recoveryEnvironment,
                p_supplier_transaction_id:
                  quote.supplierTransactionId,
                p_adjusted_source_usd: quote.sourceUsd,
                p_recipient_htg: quote.recipientHtg,
                p_supplier_cost_cents: quote.supplierCostCents,
                p_supplier_fee_cents: quote.supplierFeeCents,
                p_expires_at: new Date(quote.expiresAt).toISOString(),
              }
            );

            if (
              saved.id !== context.authorization_id ||
              saved.status !== "authorized"
            ) {
              throw new Error("INVALID_RECOVERED_QUOTE");
            }

            return saved;
          },

          markUnknown: supplierId => rpc(
            "commercial_transition_ranged_authorization",
            {
              p_authorization_id: context.authorization_id,
              p_external_reference:
                context.supplier_external_reference,
              p_environment: recoveryEnvironment,
              p_action: "authorization_unknown",
              p_supplier_transaction_id: supplierId,
            }
          ),

          recordCancelled: async supplierId => {
            const saved = await rpc(
              "commercial_record_ranged_recovered_cancellation",
              {
                p_authorization_id: context.authorization_id,
                p_external_reference:
                  context.supplier_external_reference,
                p_environment: recoveryEnvironment,
                p_supplier_transaction_id: supplierId,
              }
            );

            if (
              saved.authorization_id !== context.authorization_id ||
              saved.status !== "cancelled"
            ) {
              throw new Error("INVALID_RECOVERED_CANCELLATION");
            }

            return saved;
          },

          settle: async (transactionId, reference, id, outcome) => {
            const settlement = await rpc(
              "commercial_record_supplier_outcome",
              {
                p_transaction_id: transactionId,
                p_external_reference: reference,
                p_supplier_transaction_id: id,
                p_outcome: outcome,
              }
            );

            if (!uuid(settlement)) {
              throw new Error("INVALID_SETTLEMENT_RESPONSE");
            }

            return settlement;
          },
        }
      );

      return json(result.reconciliation_required ? 202 : 200, {
        ok: true,
        ...result,
        quote: await getQuote(context.authorization_id),
      });
    }

    // Cancellation remains possible when new sales are disabled.
    if (body.action === "cancel") {
      if (!uuid(body.authorization_id)) {
        return failure(400, "INVALID_AUTHORIZATION_ID");
      }

      const prepared = await rpc(
        "commercial_prepare_ranged_cancellation",
        {
          p_user_id: userId,
          p_authorization_id: body.authorization_id,
        }
      ) as PreparedRangedCancellation;

      if (
        !prepared ||
        prepared.authorization_id !== body.authorization_id ||
        typeof prepared.cancellation_claimed !== "boolean" ||
        (
          prepared.supplier_environment !== "production" &&
          prepared.supplier_environment !== "preproduction"
        )
      ) {
        throw new Error("INVALID_CANCELLATION_PREPARATION");
      }

      if (prepared.status === "cancelled") {
        return json(200, {
          ok: true,
          authorization_id: prepared.authorization_id,
          status: "cancelled",
          reconciliation_required: false,
        });
      }

      const cancelEnvironment = prepared.supplier_environment;

      const cancellationClient = createCommercialRangedDtoneClient(
        getCommercialDtoneConfig(cancelEnvironment),
        cancelEnvironment,
        fetch
      );

      const transition = (
        action: "record_cancelled" | "cancellation_unknown"
      ) => rpc(
        "commercial_transition_ranged_authorization",
        {
          p_authorization_id: prepared.authorization_id,
          p_external_reference:
            prepared.supplier_external_reference,
          p_environment: cancelEnvironment,
          p_action: action,
          p_supplier_transaction_id:
            prepared.supplier_transaction_id,
        }
      );

      const result = await executeRangedCancellation(
        prepared,
        {
          cancel: id => cancellationClient.cancel(id),

          lookup: reference =>
            lookupCommercialDtone(reference, cancelEnvironment),

          recordCancelled: () =>
            transition("record_cancelled"),

          markUnknown: () =>
            transition("cancellation_unknown"),
        }
      );

      return json(result.reconciliation_required ? 202 : 200, {
        ok: true,
        authorization_id: result.authorization_id,
        status: result.status,
        reconciliation_required: result.reconciliation_required,
      });
    }

    if (body.action !== "authorize" &&
        body.action !== "confirm") {
      return failure(400, "INVALID_ACTION");
    }

    if (
      !["Digicel", "Natcom"].includes(
        String(body.confirmed_carrier)
      ) ||
      body.recipient_confirmed !== true
    ) {
      return failure(400, "RECIPIENT_CONFIRMATION_REQUIRED");
    }

    const environment = await rpc(
      "commercial_sale_environment", {}
    );

    if (
      environment !== "production" &&
      environment !== "preproduction"
    ) {
      return failure(503, "SUPPLIER_UNAVAILABLE");
    }

    if (
      environment === "preproduction" &&
      Deno.env.get("COMMERCIAL_SANDBOX_SALES_ENABLED") !== "true"
    ) {
      return failure(503, "COMMERCIAL_SALES_NOT_ENABLED");
    }

    const supplier = createCommercialRangedDtoneClient(
      getCommercialDtoneConfig(environment),
      environment,
      fetch
    );

    if (body.action === "authorize") {
      if (
        !uuid(body.account_id) ||
        !uuid(body.request_id) ||
        !uuid(body.ranged_product_id) ||
        typeof body.recipient_phone !== "string" ||
        !/^\+509[0-9]{8}$/.test(body.recipient_phone) ||
        !cents(body.source_amount_cents)
      ) {
        return failure(400, "INVALID_RANGED_AUTHORIZATION_REQUEST");
      }

      // Verify the selected carrier before claiming authorization.
      const query = new URLSearchParams({
        id: `eq.${body.ranged_product_id}`,
        supplier_environment: `eq.${environment}`,
        select: "carrier",
      });

      const productResponse = await fetch(
        `${baseUrl}/rest/v1/commercial_supplier_ranged_products?${query}`,
        {
          headers: serviceHeaders,
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        }
      );

      if (!productResponse.ok) {
        return failure(503, "CATALOG_UNAVAILABLE");
      }

      const products = await productResponse.json();

      if (
        !Array.isArray(products) ||
        products.length !== 1 ||
        products[0].carrier !== body.confirmed_carrier
      ) {
        return failure(409, "COMMERCIAL_CARRIER_MISMATCH");
      }

      const claim = await rpc(
        "commercial_begin_ranged_authorization",
        {
          p_user_id: userId,
          p_account_id: body.account_id,
          p_request_id: body.request_id,
          p_ranged_product_id: body.ranged_product_id,
          p_recipient_phone: body.recipient_phone,
          p_source_amount_cents: body.source_amount_cents,
          p_expected_environment: environment,
        }
      ) as PreparedRangedAuthorization;

      const expectedProductId =
        body.confirmed_carrier === "Digicel" ? "42439" : "11213";

      if (
        !claim ||
        !uuid(claim.authorization_id) ||
        typeof claim.authorization_claimed !== "boolean" ||
        claim.supplier_environment !== environment ||
        claim.supplier_product_id !== expectedProductId ||
        claim.recipient_phone !== body.recipient_phone ||
        claim.source_amount_cents !== body.source_amount_cents
      ) {
        throw new Error("INVALID_PREPARATION_RESPONSE");
      }

      const result = await executeRangedAuthorization(
        claim,
        {
          authorize: (input) => supplier.authorize(input),

          record: (prepared, quote) => rpc(
            "commercial_record_ranged_authorization",
            {
              p_authorization_id: prepared.authorization_id,
              p_external_reference:
                prepared.supplier_external_reference,
              p_environment: environment,
              p_supplier_transaction_id:
                quote.supplierTransactionId,
              p_adjusted_source_usd: quote.sourceUsd,
              p_recipient_htg: quote.recipientHtg,
              p_supplier_cost_cents: quote.supplierCostCents,
              p_supplier_fee_cents: quote.supplierFeeCents,
              p_expires_at: new Date(quote.expiresAt).toISOString(),
            }
          ),

          markUnknown: (prepared, supplierId) => rpc(
            "commercial_transition_ranged_authorization",
            {
              p_authorization_id: prepared.authorization_id,
              p_external_reference:
                prepared.supplier_external_reference,
              p_environment: environment,
              p_action: "authorization_unknown",
              p_supplier_transaction_id: supplierId,
            }
          ),
        }
      );

      const quote = await getQuote(claim.authorization_id);

      return json(quote.quote_available ? 200 : 202, {
        ok: true,
        authorization_id: claim.authorization_id,
        status: quote.status,
        quote,
        reconciliation_required:
          !quote.quote_available &&
          result.reconciliation_required,
      });
    }

    if (
      !uuid(body.authorization_id) ||
      !cents(body.expected_selling_cents) ||
      (
        body.expected_purchase_cents !== null &&
        !cents(body.expected_purchase_cents)
      ) ||
      typeof body.expected_recipient_htg !== "number" ||
      !Number.isFinite(body.expected_recipient_htg) ||
      body.expected_recipient_htg <= 0
    ) {
      return failure(400, "INVALID_RANGED_CONFIRMATION_REQUEST");
    }

    const quote = await getQuote(body.authorization_id);

    if (quote.carrier !== body.confirmed_carrier) {
      return failure(409, "COMMERCIAL_CARRIER_MISMATCH");
    }

    const prepared = await rpc(
      "commercial_prepare_ranged_confirmation",
      {
        p_user_id: userId,
        p_authorization_id: body.authorization_id,
        p_expected_purchase_cents: body.expected_purchase_cents,
        p_expected_selling_cents: body.expected_selling_cents,
        p_expected_recipient_htg: body.expected_recipient_htg,
        p_environment: environment,
      }
    ) as PreparedRangedConfirmation;

    if (
      !prepared ||
      !uuid(prepared.transaction_id) ||
      typeof prepared.confirmation_claimed !== "boolean" ||
      prepared.supplier_environment !== environment
    ) {
      throw new Error("INVALID_PREPARATION_RESPONSE");
    }

    const result = await executeRangedConfirmation(
      prepared,
      {
        confirm: (id) => supplier.confirm(id),

        lookup: async (externalId) => {
          const response = await lookupCommercialDtone(
            externalId, environment
          );

          return interpretSupplierLookup({
            httpStatus: response.httpStatus,
            body: response.body,
            totalCount: response.totalCount,
            totalHeaderInvalid: response.totalHeaderInvalid,
            externalId,
          });
        },

        settle: async (transactionId, reference, id, outcome) => {
          const result = await rpc(
            "commercial_record_supplier_outcome",
            {
              p_transaction_id: transactionId,
              p_external_reference: reference,
              p_supplier_transaction_id: id,
              p_outcome: outcome,
            }
          );

          if (!uuid(result)) {
            throw new Error("INVALID_SETTLEMENT_RESPONSE");
          }

          return result;
        },
      }
    );

    return json(result.reconciliation_required ? 202 : 200, {
      ok: true,
      transaction_id: result.transaction_id,
      status: result.status,
      reconciliation_required: result.reconciliation_required,
    });

  } catch (error) {
    if (
      error instanceof RpcError &&
      Object.hasOwn(businessErrors, error.message)
    ) {
      return failure(
        businessErrors[error.message],
        error.message
      );
    }

    return failure(503, "COMMERCIAL_RANGED_EXECUTION_UNAVAILABLE");
  }
}

Deno.serve(handleCommercialRangedSale);
