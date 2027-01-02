import {
  interpretSupplierLookup,
} from "./supplierRecovery.ts";

export type PreparedRangedCancellation = {
  authorization_id: string;
  status: string;
  cancellation_claimed: boolean;
  supplier_environment: string;
  supplier_external_reference: string;
  supplier_transaction_id: string;
};

type LookupResponse = {
  httpStatus: number;
  body: unknown;
  totalCount: number | null;
  totalHeaderInvalid?: boolean;
};

export type RangedCancellationDependencies = {
  cancel: (supplierTransactionId: string) => Promise<unknown>;

  lookup: (externalId: string) => Promise<LookupResponse>;

  recordCancelled: (
    prepared: PreparedRangedCancellation,
  ) => Promise<unknown>;

  markUnknown: (
    prepared: PreparedRangedCancellation,
  ) => Promise<unknown>;
};

function record(value: unknown) {
  return value &&
    typeof value === "object" &&
    !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function hasVerifiedCancellation(
  response: LookupResponse,
  prepared: PreparedRangedCancellation,
): boolean {
  const lookup = interpretSupplierLookup({
    ...response,
    externalId: prepared.supplier_external_reference,
  });

  if (
    lookup.kind !== "transaction" ||
    lookup.disposition !== "rejected" ||
    lookup.transactionId !== prepared.supplier_transaction_id
  ) {
    return false;
  }

  const rows = Array.isArray(response.body)
    ? response.body
    : [response.body];

  const matches = rows.map(record).filter(row =>
    row?.external_id === prepared.supplier_external_reference &&
    String(row?.id) === prepared.supplier_transaction_id
  );

  if (matches.length !== 1) return false;

  const status = record(matches[0]?.status);
  const statusClass = record(status?.class);

  // Require explicit supplier cancellation evidence.
  // A generic rejection or missing transaction is insufficient.
  return statusClass?.message === "CANCELLED" &&
    typeof status?.message === "string" &&
    (
      status.message === "CANCELLED" ||
      status.message.startsWith("CANCELLED-")
    );
}

export async function executeRangedCancellation(
  prepared: PreparedRangedCancellation,
  dependencies: RangedCancellationDependencies,
) {
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    !uuidPattern.test(prepared.authorization_id) ||
    !uuidPattern.test(prepared.supplier_external_reference) ||
    !/^[1-9][0-9]{0,18}$/.test(prepared.supplier_transaction_id) ||
    !["production", "preproduction"].includes(
      prepared.supplier_environment
    )
  ) {
    throw new Error("INVALID_PREPARED_RANGED_CANCELLATION");
  }

  if (prepared.status === "cancelled") {
    return {
      authorization_id: prepared.authorization_id,
      status: "cancelled",
      cancellation_attempted: false,
      reconciliation_required: false,
    };
  }

  if (
    !["cancelling", "cancellation_unknown"].includes(
      prepared.status
    ) ||
    (
      prepared.cancellation_claimed === true &&
      prepared.status !== "cancelling"
    )
  ) {
    throw new Error("INVALID_RANGED_CANCELLATION_STATE");
  }

  const attempted = prepared.cancellation_claimed === true;

  if (attempted) {
    try {
      await dependencies.cancel(
        prepared.supplier_transaction_id
      );
    } catch {
      // Uncertain supplier response. Never retry blindly.
    }
  }

  try {
    const response = await dependencies.lookup(
      prepared.supplier_external_reference
    );

    if (hasVerifiedCancellation(response, prepared)) {
      await dependencies.recordCancelled(prepared);

      return {
        authorization_id: prepared.authorization_id,
        status: "cancelled",
        cancellation_attempted: attempted,
        reconciliation_required: false,
      };
    }
  } catch {
    // Continue to durable uncertain state.
  }

  if (attempted) {
    try {
      await dependencies.markUnknown(prepared);
    } catch {
      // The durable cancellation claim still exists.
    }
  }

  return {
    authorization_id: prepared.authorization_id,
    status: "cancellation_unknown",
    cancellation_attempted: attempted,
    reconciliation_required: true,
  };
}
