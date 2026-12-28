import {
  validateCommercialSaleRequest,
} from "../_shared/commercialSaleRequest.ts";

import {
  executePreparedCommercialSale,
  type PreparedCommercialSale,
} from "../_shared/commercialSaleExecution.ts";

import {
  submitCommercialDtone,
  lookupCommercialDtone,
} from "../_shared/commercialDtoneClient.ts";

import {
  getCommercialDtoneConfig,
} from "../_shared/commercialDtoneConfig.ts";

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

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function errorResponse(status: number, code: string) {
  return jsonResponse(status, {
    ok: false,
    code,
  });
}

class RpcError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

const businessErrors: Record<string, number> = {
  COMMERCIAL_OWNER_REQUIRED: 403,
  COMMERCIAL_SELLER_REQUIRED: 403,
  COMMERCIAL_PRICE_CHANGED: 409,
  COMMERCIAL_CARRIER_MISMATCH: 409,
  SUPPLIER_PRODUCT_UNAVAILABLE: 409,
  COMMERCIAL_PRODUCT_NOT_VERIFIED_FIXED: 409,
  COMMERCIAL_ACCOUNT_UNAVAILABLE: 409,
  COMMERCIAL_DISPUTE_RESTRICTION: 409,
  OUTSTANDING_BUSINESS_DEFICIT: 409,
  TRANSACTION_IDEMPOTENCY_CONFLICT: 409,
  COMMERCIAL_UNRESOLVED_SALE_EXISTS: 409,
  COMMERCIAL_DUPLICATE_PENDING_PURCHASE: 409,
  COMMERCIAL_SALES_NOT_ENABLED: 503,
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  if (request.method !== "POST") {
    return errorResponse(405, "METHOD_NOT_ALLOWED");
  }

  const baseUrl = Deno.env.get("SUPABASE_URL")
    ?.trim().replace(/\/+$/, "");

  const serviceRoleKey =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();

  if (!baseUrl || !serviceRoleKey) {
    return errorResponse(503, "SERVICE_UNAVAILABLE");
  }

  const accessToken = request.headers
    .get("Authorization")
    ?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();

  if (!accessToken) {
    return errorResponse(401, "AUTHENTICATION_REQUIRED");
  }

  try {
    const authResponse = await fetch(
      `${baseUrl}/auth/v1/user`,
      {
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${accessToken}`,
        },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!authResponse.ok) {
      return authResponse.status === 401 ||
        authResponse.status === 403
        ? errorResponse(401, "INVALID_SESSION")
        : errorResponse(503, "AUTHENTICATION_UNAVAILABLE");
    }

    const user = await authResponse.json();

    if (
      typeof user?.id !== "string" ||
      !uuidPattern.test(user.id)
    ) {
      return errorResponse(401, "INVALID_SESSION");
    }

    let body;

    try {
      body = validateCommercialSaleRequest(
        await request.json(),
      );
    } catch (error) {
      return errorResponse(
        400,
        error instanceof SyntaxError
          ? "INVALID_JSON"
          : error instanceof Error
          ? error.message
          : "INVALID_SALE_REQUEST",
      );
    }

    async function rpc(
      name: string,
      parameters: Record<string, unknown>,
    ): Promise<unknown> {
      const response = await fetch(
        `${baseUrl}/rest/v1/rpc/${name}`,
        {
          method: "POST",
          headers: {
            apikey: serviceRoleKey!,
            Authorization: `Bearer ${serviceRoleKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(parameters),
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        },
      );

      if (!response.ok) {
        const failure = await response.json()
          .catch(() => null);

        if (
          failure?.code === "23505" &&
          typeof failure?.message === "string" &&
          failure.message.includes(
            '"commercial_one_unresolved_sale_per_account"'
          )
        ) {
          throw new RpcError(
            "COMMERCIAL_UNRESOLVED_SALE_EXISTS",
          );
        }

        if (
          failure?.code === "23505" &&
          typeof failure?.message === "string" &&
          failure.message.includes(
            '"commercial_one_pending_purchase_per_wallet"'
          )
        ) {
          throw new RpcError(
            "COMMERCIAL_DUPLICATE_PENDING_PURCHASE",
          );
        }

        throw new RpcError(
          typeof failure?.message === "string"
            ? failure.message
            : "COMMERCIAL_RPC_FAILED",
        );
      }

      return await response.json();
    }

    const expectedEnvironment = await rpc(
      "commercial_sale_environment",
      {},
    );

    if (
      expectedEnvironment !== "preproduction" &&
      expectedEnvironment !== "production"
    ) {
      throw new Error("COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED");
    }

    if (
      expectedEnvironment === "preproduction" &&
      Deno.env.get("COMMERCIAL_SANDBOX_SALES_ENABLED") !== "true"
    ) {
      return errorResponse(503, "COMMERCIAL_SALES_NOT_ENABLED");
    }

    try {
      getCommercialDtoneConfig(expectedEnvironment);
    } catch {
      return errorResponse(503, "SUPPLIER_UNAVAILABLE");
    }

    const prepared = await rpc(
      "commercial_prepare_sale",
      {
        p_user_id: user.id,
        p_account_id: body.account_id,
        p_request_id: body.request_id,
        p_product_id: body.product_id,
        p_recipient_phone: body.recipient_phone,
        p_expected_purchase_cents:
          body.expected_purchase_cents,
        p_expected_selling_cents:
          body.expected_selling_cents,
        p_confirmed_carrier: body.confirmed_carrier,
        p_recipient_confirmed: body.recipient_confirmed,
        p_expected_environment: expectedEnvironment,
      },
    ) as PreparedCommercialSale;

    if (
      !prepared ||
      typeof prepared.transaction_id !== "string" ||
      !uuidPattern.test(prepared.transaction_id) ||
      typeof prepared.submission_authorized !== "boolean"
    ) {
      throw new Error("INVALID_PREPARATION_RESPONSE");
    }

    if (prepared.supplier_environment !== expectedEnvironment) {
      throw new Error("COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED");
    }

    const environment = prepared.supplier_environment;

    const result = await executePreparedCommercialSale(
      prepared,
      {
        submit: (payload) =>
          submitCommercialDtone(payload, environment),

        lookup: async (externalId) => {
          const response =
            await lookupCommercialDtone(externalId, environment);

          return interpretSupplierLookup({
            httpStatus: response.httpStatus,
            body: response.body,
            totalCount: response.totalCount,
            totalHeaderInvalid:
              response.totalHeaderInvalid,
            externalId,
          });
        },

        settle: async (
          transactionId,
          externalReference,
          supplierTransactionId,
          outcome,
        ) => {
          const settlement = await rpc(
            "commercial_record_supplier_outcome",
            {
              p_transaction_id: transactionId,
              p_external_reference: externalReference,
              p_supplier_transaction_id:
                supplierTransactionId,
              p_outcome: outcome,
            },
          );

          if (
            typeof settlement !== "string" ||
            !uuidPattern.test(settlement)
          ) {
            throw new Error("INVALID_SETTLEMENT_RESPONSE");
          }

          return settlement;
        },
      },
    );

    const terminal =
      result.status === "completed" ||
      result.status === "failed";

    return jsonResponse(terminal ? 200 : 202, {
      ok: true,
      transaction_id: result.transaction_id,
      status: result.status,
      reconciliation_required: !terminal,
    });

  } catch (error) {
    if (
      error instanceof RpcError &&
      Object.hasOwn(businessErrors, error.code)
    ) {
      return errorResponse(
        businessErrors[error.code],
        error.code,
      );
    }

    return errorResponse(
      503, "COMMERCIAL_EXECUTION_UNAVAILABLE"
    );
  }
});
