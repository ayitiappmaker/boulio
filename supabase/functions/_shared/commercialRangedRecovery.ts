import {
  interpretSupplierLookup,
} from "./supplierRecovery.ts";

import {
  interpretCommercialSupplierOutcome,
} from "./commercialSupplierOutcome.ts";

import {
  parseCommercialRangedQuote,
} from "./commercialRangedPricing.ts";

import {
  hasVerifiedCancellation,
} from "./commercialRangedCancellation.ts";

export type RangedRecoveryContext = {
  authorization_id: string;
  status: string;
  supplier_environment: "production" | "preproduction";
  supplier_external_reference: string;
  supplier_transaction_id: string | null;
  supplier_product_id: "42439" | "11213";
  recipient_phone: string;
  source_amount_cents: number;
  transaction_id: string | null;
  transaction_status: string | null;
};

type LookupResponse = {
  httpStatus: number;
  body: unknown;
  totalCount: number | null;
  totalHeaderInvalid?: boolean;
};

type Quote = ReturnType<typeof parseCommercialRangedQuote>;

export type RangedRecoveryDependencies = {
  lookup: (externalId: string) => Promise<LookupResponse>;
  recordQuote: (quote: Quote) => Promise<unknown>;
  markUnknown: (supplierId: string) => Promise<unknown>;
  recordCancelled: (supplierId: string) => Promise<unknown>;
  settle: (
    transactionId: string,
    externalReference: string,
    supplierId: string,
    outcome: "completed" | "failed",
  ) => Promise<unknown>;
};

function record(value: unknown) {
  return value &&
    typeof value === "object" &&
    !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function recoverRangedExecution(
  context: RangedRecoveryContext,
  dependencies: RangedRecoveryDependencies,
  clock = Date.now,
) {
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    !uuidPattern.test(context.authorization_id) ||
    !uuidPattern.test(context.supplier_external_reference) ||
    !["production", "preproduction"].includes(
      context.supplier_environment
    )
  ) {
    throw new Error("INVALID_RANGED_RECOVERY_CONTEXT");
  }

  const result = (
    status: string,
    required: boolean,
    transactionStatus = context.transaction_status,
  ) => ({
    authorization_id: context.authorization_id,
    status,
    transaction_id: context.transaction_id,
    transaction_status: transactionStatus,
    reconciliation_required: required,
  });

  if (["cancelled", "rejected"].includes(context.status)) {
    return result(context.status, false);
  }

  if (
    context.status === "confirmation_claimed" &&
    ["completed", "failed"].includes(
      context.transaction_status ?? ""
    )
  ) {
    return result(context.status, false);
  }

  const hold = () => result(context.status, true);

  try {
    // Recovery is always lookup-only at the supplier.
    const response = await dependencies.lookup(
      context.supplier_external_reference
    );

    const lookup = interpretSupplierLookup({
      ...response,
      externalId: context.supplier_external_reference,
    });

    if (lookup.kind !== "transaction") return hold();

    const supplierId = lookup.transactionId;

    if (
      !supplierId ||
      !/^[1-9][0-9]{0,18}$/.test(supplierId) ||
      BigInt(supplierId) > 9223372036854775807n ||
      (
        context.supplier_transaction_id !== null &&
        context.supplier_transaction_id !== supplierId
      )
    ) {
      return hold();
    }

    // Confirmed-sale recovery uses the existing settlement RPC.
    if (context.status === "confirmation_claimed") {
      if (
        !context.transaction_id ||
        !uuidPattern.test(context.transaction_id) ||
        context.supplier_transaction_id !== supplierId ||
        !["processing", "unresolved"].includes(
          context.transaction_status ?? ""
        )
      ) {
        return hold();
      }

      const decision = interpretCommercialSupplierOutcome(
        lookup,
        context.supplier_external_reference
      );

      if (decision.action === "hold") return hold();

      const outcome = decision.action === "capture"
        ? "completed" : "failed";

      await dependencies.settle(
        context.transaction_id,
        context.supplier_external_reference,
        supplierId,
        outcome
      );

      return result(context.status, false, outcome);
    }

    const rows = Array.isArray(response.body)
      ? response.body
      : [response.body];

    if (
      rows.length !== 1 ||
      (response.totalCount !== null && response.totalCount !== 1)
    ) {
      return hold();
    }

    const row = record(rows[0]);

    if (
      !row ||
      (
        typeof row.id === "number" &&
        !Number.isSafeInteger(row.id)
      ) ||
      String(row.id) !== supplierId ||
      row.external_id !== context.supplier_external_reference
    ) {
      return hold();
    }

    const product = record(row.product);
    const recipient = record(row.credit_party_identifier);

    // Recover an unknown supplier ID only from matching identity.
    if (
      context.supplier_transaction_id === null &&
      (
        String(product?.id) !== context.supplier_product_id ||
        product?.type !== "RANGED_VALUE_RECHARGE" ||
        recipient?.mobile_number !== context.recipient_phone
      )
    ) {
      return hold();
    }

    if (hasVerifiedCancellation(response, {
      authorization_id: context.authorization_id,
      status: context.status,
      cancellation_claimed: false,
      supplier_environment: context.supplier_environment,
      supplier_external_reference:
        context.supplier_external_reference,
      supplier_transaction_id: supplierId,
    })) {
      await dependencies.recordCancelled(supplierId);
      return result("cancelled", false);
    }

    if (
      !["authorizing", "authorization_unknown"].includes(
        context.status
      )
    ) {
      return hold();
    }

    const status = record(row.status);
    const statusClass = record(status?.class);

    // Never convert a confirmed supplier transaction into a quote.
    if (
      status?.message !== "CREATED" ||
      statusClass?.id !== 1 ||
      row.confirmation_date != null
    ) {
      return hold();
    }

    try {
      const quote = parseCommercialRangedQuote(
        row,
        {
          supplierProductId: context.supplier_product_id,
          externalId: context.supplier_external_reference,
          recipientPhone: context.recipient_phone,
          requestedSourceUsd: context.source_amount_cents / 100,
        },
        clock()
      );

      await dependencies.recordQuote(quote);

      return result("authorized", false);

    } catch {
      // Keep the verified supplier identity for cancellation
      // when the quote cannot safely be used.
      await dependencies.markUnknown(supplierId);

      return result("authorization_unknown", true);
    }

  } catch {
    return hold();
  }
}
