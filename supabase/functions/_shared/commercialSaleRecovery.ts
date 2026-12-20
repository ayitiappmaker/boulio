import type { SupplierLookup } from "./supplierRecovery.ts";

import {
  interpretCommercialSupplierOutcome,
} from "./commercialSupplierOutcome.ts";

export type RecoverableCommercialSale = {
  id: string;
  status: string;
  supplier: string;
  supplier_environment: string;
  supplier_external_reference: string;
  supplier_transaction_id: string | null;
};

export type CommercialRecoveryDependencies = {
  lookup: (
    externalId: string,
  ) => Promise<SupplierLookup>;

  settle: (
    transactionId: string,
    externalReference: string,
    supplierTransactionId: string,
    outcome: "completed" | "failed",
  ) => Promise<unknown>;
};

export async function recoverCommercialSale(
  sale: RecoverableCommercialSale,
  dependencies: CommercialRecoveryDependencies,
) {
  const result = (
    status: string,
    reconciliationRequired: boolean,
  ) => ({
    transaction_id: sale.id,
    status,
    reconciliation_required: reconciliationRequired,
  });

  if (
    sale.status === "completed" ||
    sale.status === "failed"
  ) {
    return result(sale.status, false);
  }

  if (
    sale.supplier !== "dtone" ||
    !["preproduction", "production"].includes(sale.supplier_environment) ||
    !["processing", "unresolved"].includes(sale.status) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(sale.supplier_external_reference)
  ) {
    throw new Error("COMMERCIAL_RECOVERY_NOT_ALLOWED");
  }

  try {
    const lookup = await dependencies.lookup(
      sale.supplier_external_reference,
    );

    const decision = interpretCommercialSupplierOutcome(
      lookup,
      sale.supplier_external_reference,
    );

    if (decision.action === "hold") {
      return result(sale.status, true);
    }

    if (
      sale.supplier_transaction_id !== null &&
      sale.supplier_transaction_id !==
        decision.supplierTransactionId
    ) {
      return result(sale.status, true);
    }

    const outcome =
      decision.action === "capture"
        ? "completed"
        : "failed";

    await dependencies.settle(
      sale.id,
      sale.supplier_external_reference,
      decision.supplierTransactionId,
      outcome,
    );

    return result(outcome, false);

  } catch {
    return result(sale.status, true);
  }
}
