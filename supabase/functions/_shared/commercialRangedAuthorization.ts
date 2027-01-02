import {
  buildRangedAuthorizationPayload,
  type RangedAuthorizationRequest,
} from "./commercialRangedDtone.ts";

import {
  parseCommercialRangedQuote,
} from "./commercialRangedPricing.ts";

import type {
  CommercialSupplierEnvironment,
} from "./commercialDtoneConfig.ts";

export type PreparedRangedAuthorization = {
  authorization_id: string;
  status: string;
  authorization_claimed: boolean;
  supplier_environment: CommercialSupplierEnvironment;
  supplier_external_reference: string;
  supplier_product_id: "42439" | "11213";
  recipient_phone: string;
  source_amount_cents: number;
  source_min_usd: number;
  source_max_usd: number;
};

type ParsedQuote = ReturnType<typeof parseCommercialRangedQuote>;

export type RangedAuthorizationDependencies = {
  authorize: (
    request: RangedAuthorizationRequest,
    environment: CommercialSupplierEnvironment,
  ) => Promise<{
    ok: boolean;
    httpStatus: number;
    body: unknown;
  }>;

  record: (
    claim: PreparedRangedAuthorization,
    quote: ParsedQuote,
  ) => Promise<{
    id: string;
    status: string;
  }>;

  markUnknown: (
    claim: PreparedRangedAuthorization,
    supplierTransactionId: string | null,
  ) => Promise<unknown>;
};

export async function executeRangedAuthorization(
  claim: PreparedRangedAuthorization,
  dependencies: RangedAuthorizationDependencies,
  clock = Date.now,
) {
  if (claim.authorization_claimed !== true) {
    return {
      authorization_id: claim.authorization_id,
      status: claim.status,
      authorization_attempted: false,
      reconciliation_required: [
        "authorizing",
        "authorization_unknown",
        "cancelling",
        "cancellation_unknown",
      ].includes(claim.status),
    };
  }

  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    claim.status !== "authorizing" ||
    !uuidPattern.test(claim.authorization_id) ||
    !uuidPattern.test(claim.supplier_external_reference) ||
    !["production", "preproduction"].includes(
      claim.supplier_environment
    )
  ) {
    throw new Error("INVALID_PREPARED_RANGED_AUTHORIZATION");
  }

  const request: RangedAuthorizationRequest = {
    supplierProductId: claim.supplier_product_id,
    externalId: claim.supplier_external_reference,
    recipientPhone: claim.recipient_phone,
    sourceAmountCents: claim.source_amount_cents,
    sourceMinUsd: claim.source_min_usd,
    sourceMaxUsd: claim.source_max_usd,
  };

  // Validate locally before contacting DT One.
  buildRangedAuthorizationPayload(request);

  let supplierTransactionId: string | null = null;

  try {
    const response = await dependencies.authorize(
      request,
      claim.supplier_environment
    );

    if (
      response.ok !== true ||
      response.httpStatus < 200 ||
      response.httpStatus >= 300
    ) {
      throw new Error("SUPPLIER_AUTHORIZATION_UNCERTAIN");
    }

    const quote = parseCommercialRangedQuote(
      response.body,
      {
        supplierProductId: request.supplierProductId,
        externalId: request.externalId,
        recipientPhone: request.recipientPhone,
        requestedSourceUsd: request.sourceAmountCents / 100,
      },
      clock()
    );

    supplierTransactionId = quote.supplierTransactionId;

    const saved = await dependencies.record(claim, quote);

    if (
      saved.id !== claim.authorization_id ||
      saved.status !== "authorized"
    ) {
      throw new Error("RANGED_QUOTE_PERSISTENCE_UNCERTAIN");
    }

    return {
      authorization_id: claim.authorization_id,
      status: "authorized",
      authorization_attempted: true,
      reconciliation_required: false,
    };

  } catch {
    let recoveryRecorded = false;

    try {
      await dependencies.markUnknown(
        claim,
        supplierTransactionId
      );

      recoveryRecorded = true;
    } catch {
      // The durable authorization claim already exists.
      // Recover by external reference without resubmission.
    }

    return {
      authorization_id: claim.authorization_id,
      status: "authorization_unknown",
      authorization_attempted: true,
      reconciliation_required: true,
      recovery_recorded: recoveryRecorded,
    };
  }
}
