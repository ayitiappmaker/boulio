import {
  type SupplierLookup,
} from "./supplierRecovery.ts";

export type CommercialSupplierOutcome =
  | {
      action: "capture";
      supplierTransactionId: string;
    }
  | {
      action: "release";
      supplierTransactionId: string;
      failureCode: string;
    }
  | {
      action: "hold";
      reason: string;
    };

export function interpretCommercialSupplierOutcome(
  lookup: SupplierLookup,
  expectedExternalId: string,
): CommercialSupplierOutcome {
  if (lookup.kind !== "transaction") {
    return {
      action: "hold",
      reason: lookup.reason,
    };
  }

  if (
    !expectedExternalId.trim() ||
    lookup.externalId !== expectedExternalId
  ) {
    return {
      action: "hold",
      reason: "supplier_reference_mismatch",
    };
  }

  const transactionId = lookup.transactionId?.trim();

  if (!transactionId) {
    return {
      action: "hold",
      reason: "supplier_transaction_id_missing",
    };
  }

  switch (lookup.disposition) {
    case "delivered":
      return {
        action: "capture",
        supplierTransactionId: transactionId,
      };

    case "rejected":
      return {
        action: "release",
        supplierTransactionId: transactionId,
        failureCode: "SUPPLIER_REJECTED",
      };

    default:
      return {
        action: "hold",
        reason: lookup.disposition,
      };
  }
}
