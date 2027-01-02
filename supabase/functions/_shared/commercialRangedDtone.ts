import {
  buildBasicAuthHeader,
  parseJsonRecord,
  type DtOneConfigOk,
} from "./dtoneClient.ts";

import {
  assertCommercialDtoneConfig,
  type CommercialSupplierEnvironment,
} from "./commercialDtoneConfig.ts";

export type RangedAuthorizationRequest = {
  supplierProductId: "42439" | "11213";
  externalId: string;
  recipientPhone: string;
  sourceAmountCents: number;
  sourceMinUsd: number;
  sourceMaxUsd: number;
};

export function buildRangedAuthorizationPayload(
  request: RangedAuthorizationRequest,
) {
  const sourceUsd = request.sourceAmountCents / 100;

  if (
    !["42439", "11213"].includes(request.supplierProductId) ||
    !/^\S{1,40}$/.test(request.externalId) ||
    !/^\+509[0-9]{8}$/.test(request.recipientPhone) ||
    !Number.isSafeInteger(request.sourceAmountCents) ||
    request.sourceAmountCents <= 0 ||
    !Number.isFinite(request.sourceMinUsd) ||
    !Number.isFinite(request.sourceMaxUsd) ||
    request.sourceMinUsd <= 0 ||
    request.sourceMaxUsd < request.sourceMinUsd ||
    sourceUsd < request.sourceMinUsd ||
    sourceUsd > request.sourceMaxUsd
  ) {
    throw new Error("INVALID_RANGED_AUTHORIZATION_REQUEST");
  }

  return {
    product_id: Number(request.supplierProductId),
    external_id: request.externalId,
    credit_party_identifier: {
      mobile_number: request.recipientPhone,
    },
    calculation_mode: "SOURCE_AMOUNT" as const,
    source: {
      unit_type: "CURRENCY" as const,
      unit: "USD" as const,
      amount: sourceUsd,
    },
    auto_confirm: false as const,
  };
}

function validateSupplierTransactionId(id: string) {
  if (
    !/^[1-9][0-9]{0,18}$/.test(id) ||
    BigInt(id) > 9223372036854775807n
  ) {
    throw new Error("INVALID_SUPPLIER_TRANSACTION_ID");
  }
}

export function createCommercialRangedDtoneClient(
  config: DtOneConfigOk,
  environment: CommercialSupplierEnvironment,
  transport: typeof fetch,
) {
  if (
    environment !== "production" &&
    environment !== "preproduction"
  ) {
    throw new Error("COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED");
  }

  assertCommercialDtoneConfig(config, environment);

  async function post(
    path: string,
    payload?: Record<string, unknown>,
  ) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);

    try {
      const response = await transport(
        `${config.baseUrl}${path}`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: buildBasicAuthHeader(
              config.username,
              config.password,
            ),
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          ...(payload
            ? { body: JSON.stringify(payload) }
            : {}),
          signal: controller.signal,
        },
      );

      const raw = await response.text();

      return {
        ok: response.ok,
        httpStatus: response.status,
        body: parseJsonRecord(raw),
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    authorize(request: RangedAuthorizationRequest) {
      return post(
        config.transactionsPath,
        buildRangedAuthorizationPayload(request),
      );
    },

    confirm(supplierTransactionId: string) {
      validateSupplierTransactionId(supplierTransactionId);

      return post(
        `${config.transactionsPath}/${supplierTransactionId}/confirm`,
      );
    },

    cancel(supplierTransactionId: string) {
      validateSupplierTransactionId(supplierTransactionId);

      return post(
        `/transactions/${supplierTransactionId}/cancel`,
      );
    },
  };
}
