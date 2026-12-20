import {
  recoverCommercialSale,
  type RecoverableCommercialSale,
} from "../_shared/commercialSaleRecovery.ts";

import {
  lookupCommercialDtone,
} from "../_shared/commercialDtoneClient.ts";

import {
  getCommercialDtoneConfig,
} from "../_shared/commercialDtoneConfig.ts";

import {
  interpretSupplierLookup,
} from "../_shared/supplierRecovery.ts";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function fail(status: number, code: string) {
  return reply(status, {ok: false, code});
}

async function secretMatches(
  actual: string,
  expected: string,
): Promise<boolean> {
  const encoder = new TextEncoder();

  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(actual)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);

  const left = new Uint8Array(a);
  const right = new Uint8Array(b);

  let difference = 0;

  for (let i = 0; i < left.length; i++) {
    difference |= left[i] ^ right[i];
  }

  return difference === 0;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return fail(405, "METHOD_NOT_ALLOWED");
  }

  const baseUrl = Deno.env.get("SUPABASE_URL")
    ?.trim().replace(/\/+$/, "");

  const serviceKey =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();

  const adminSecret =
    Deno.env.get("FULFILLMENT_ADMIN_SECRET")?.trim();

  if (!baseUrl || !serviceKey || !adminSecret) {
    return fail(503, "SERVICE_UNAVAILABLE");
  }

  const token = request.headers
    .get("Authorization")
    ?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";

  const suppliedSecret = request.headers
    .get("x-fulfillment-admin-secret") ?? "";

  if (
    !await secretMatches(token, serviceKey) ||
    !await secretMatches(suppliedSecret, adminSecret)
  ) {
    return fail(403, "RECOVERY_NOT_AUTHORIZED");
  }

  let body;

  try {
    body = await request.json();
  } catch {
    return fail(400, "INVALID_JSON");
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    typeof body.transaction_id !== "string" ||
    !uuidPattern.test(body.transaction_id)
  ) {
    return fail(400, "INVALID_RECOVERY_REQUEST");
  }

  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };

  try {
    const query = new URLSearchParams({
      id: `eq.${body.transaction_id}`,
      select: [
        "id",
        "status",
        "supplier",
        "supplier_environment",
        "supplier_external_reference",
        "supplier_transaction_id",
      ].join(","),
      limit: "1",
    });

    const response = await fetch(
      `${baseUrl}/rest/v1/commercial_transactions?${query}`,
      {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!response.ok) {
      return fail(503, "TRANSACTION_LOOKUP_FAILED");
    }

    const rows = await response.json();

    if (!Array.isArray(rows)) {
      return fail(503, "INVALID_TRANSACTION_RESPONSE");
    }

    if (rows.length === 0) {
      return fail(404, "TRANSACTION_NOT_FOUND");
    }

    const sale = rows[0] as RecoverableCommercialSale;

    if (
      sale.id !== body.transaction_id ||
      sale.supplier !== "dtone" ||
      !["preproduction", "production"].includes(sale.supplier_environment)
    ) {
      return fail(409, "COMMERCIAL_RECOVERY_NOT_ALLOWED");
    }

    if (
      sale.status === "completed" ||
      sale.status === "failed"
    ) {
      return reply(200, {
        ok: true,
        transaction_id: sale.id,
        status: sale.status,
        reconciliation_required: false,
      });
    }

    if (!["processing", "unresolved"].includes(sale.status)) {
      return fail(409, "COMMERCIAL_RECOVERY_NOT_ALLOWED");
    }

    const environmentResponse = await fetch(
      `${baseUrl}/rest/v1/rpc/commercial_recovery_environment`,
      {
        method: "POST",
        headers,
        body: "{}",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!environmentResponse.ok ||
      await environmentResponse.json() !== sale.supplier_environment) {
      return fail(409, "COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED");
    }

    if (
      sale.supplier_environment === "preproduction" &&
      Deno.env.get("COMMERCIAL_SANDBOX_RECOVERY_ENABLED") !== "true"
    ) {
      return fail(503, "COMMERCIAL_RECOVERY_DISABLED");
    }

    getCommercialDtoneConfig(
      sale.supplier_environment as "preproduction" | "production",
    );

    const result = await recoverCommercialSale(sale, {
      lookup: async (externalId) => {
        const lookup = await lookupCommercialDtone(
            externalId,
            sale.supplier_environment as "preproduction" | "production",
          );

        return interpretSupplierLookup({
          httpStatus: lookup.httpStatus,
          body: lookup.body,
          totalCount: lookup.totalCount,
          totalHeaderInvalid: lookup.totalHeaderInvalid,
          externalId,
        });
      },

      settle: async (
        transactionId,
        externalReference,
        supplierTransactionId,
        outcome,
      ) => {
        const settled = await fetch(
          `${baseUrl}/rest/v1/rpc/commercial_record_supplier_outcome`,
          {
            method: "POST",
            headers,
            redirect: "error",
            signal: AbortSignal.timeout(15000),
            body: JSON.stringify({
              p_transaction_id: transactionId,
              p_external_reference: externalReference,
              p_supplier_transaction_id: supplierTransactionId,
              p_outcome: outcome,
            }),
          },
        );

        if (!settled.ok) {
          throw new Error("RECOVERY_SETTLEMENT_FAILED");
        }

        const ledgerId = await settled.json();

        if (
          typeof ledgerId !== "string" ||
          !uuidPattern.test(ledgerId)
        ) {
          throw new Error("INVALID_SETTLEMENT_RESPONSE");
        }

        return ledgerId;
      },
    });

    return reply(
      result.reconciliation_required ? 202 : 200,
      {ok: true, ...result},
    );

  } catch {
    return fail(503, "COMMERCIAL_RECOVERY_UNAVAILABLE");
  }
});
