import type { SupplierLookup } from "./supplierRecovery.ts";

import {
  interpretCommercialSupplierOutcome,
} from "./commercialSupplierOutcome.ts";

export type PreparedRangedConfirmation = {
  transaction_id: string;
  status: string;
  confirmation_claimed: boolean;
  supplier_environment: string;
  supplier_transaction_id: string;
  supplier_external_reference: string;
  expires_at: string;
};

export type RangedConfirmationDependencies = {
  confirm: (supplierTransactionId: string) => Promise<unknown>;
  lookup: (externalId: string) => Promise<SupplierLookup>;
  settle: (
    transactionId: string,
    externalReference: string,
    supplierTransactionId: string,
    outcome: "completed" | "failed",
  ) => Promise<unknown>;
};

export async function executeRangedConfirmation(
  sale: PreparedRangedConfirmation,
  dependencies: RangedConfirmationDependencies,
  now = Date.now(),
) {
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (sale.confirmation_claimed !== true) {
    return {
      transaction_id: sale.transaction_id,
      status: sale.status,
      confirmation_attempted: false,
      reconciliation_required: [
        "processing", "unresolved",
      ].includes(sale.status),
    };
  }

  const expiry = Date.parse(sale.expires_at);

  if (
    sale.status !== "processing" ||
    !["production", "preproduction"].includes(
      sale.supplier_environment
    ) ||
    !uuidPattern.test(sale.transaction_id) ||
    !uuidPattern.test(sale.supplier_external_reference) ||
    !/^[1-9][0-9]{0,18}$/.test(sale.supplier_transaction_id) ||
    !Number.isFinite(expiry)
  ) {
    throw new Error("INVALID_PREPARED_RANGED_CONFIRMATION");
  }

  let confirmationAttempted = false;

  // Never confirm an expired authorization.
  // Expiration alone is not evidence of supplier failure.
  if (expiry > now) {
    confirmationAttempted = true;

    try {
      await dependencies.confirm(
        sale.supplier_transaction_id
      );
    } catch {
      // The supplier may have received the confirmation.
      // Never automatically submit confirmation again.
    }
  }

  const hold = () => ({
    transaction_id: sale.transaction_id,
    status: "processing",
    confirmation_attempted: confirmationAttempted,
    reconciliation_required: true,
  });

  try {
    const lookup = await dependencies.lookup(
      sale.supplier_external_reference
    );

    // Both supplier identifiers must match before settlement.
    if (
      lookup.kind !== "transaction" ||
      lookup.transactionId !== sale.supplier_transaction_id
    ) {
      return hold();
    }

    const decision = interpretCommercialSupplierOutcome(
      lookup,
      sale.supplier_external_reference
    );

    if (decision.action === "hold") {
      return hold();
    }

    const outcome =
      decision.action === "capture"
        ? "completed"
        : "failed";

    await dependencies.settle(
      sale.transaction_id,
      sale.supplier_external_reference,
      sale.supplier_transaction_id,
      outcome
    );

    return {
      transaction_id: sale.transaction_id,
      status: outcome,
      confirmation_attempted: confirmationAttempted,
      reconciliation_required: false,
    };

  } catch {
    return hold();
  }
}
