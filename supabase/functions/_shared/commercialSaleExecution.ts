import type { DtOnePayload } from "./dtoneClient.ts";
import type { SupplierLookup } from "./supplierRecovery.ts";

import {
  interpretCommercialSupplierOutcome,
} from "./commercialSupplierOutcome.ts";

export type PreparedCommercialSale = {
  transaction_id: string;
  status: string;
  submission_authorized: boolean;
  supplier_environment: string;
  supplier_product_id: string;
  supplier_external_reference: string;
  recipient_phone: string;
};

export type CommercialExecutionDependencies = {
  submit: (payload: DtOnePayload) => Promise<unknown>;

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

export async function executePreparedCommercialSale(
  sale: PreparedCommercialSale,
  dependencies: CommercialExecutionDependencies,
) {
  if (sale.submission_authorized !== true) {
    return {
      transaction_id: sale.transaction_id,
      status: sale.status,
      submitted: false,
    };
  }

  if (
    sale.status !== "processing" ||
    !["preproduction", "production"].includes(sale.supplier_environment) ||
    !sale.supplier_product_id?.trim() ||
    !/^\+509[0-9]{8}$/.test(sale.recipient_phone) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(sale.supplier_external_reference)
  ) {
    throw new Error("INVALID_PREPARED_COMMERCIAL_SALE");
  }

  const payload: DtOnePayload = {
    product_id: sale.supplier_product_id,
    credit_party_identifier: {
      mobile_number: sale.recipient_phone,
    },
    external_id: sale.supplier_external_reference,
    auto_confirm: true,
  };

  // Never retry submission after an uncertain response.
  try {
    const response = await dependencies.submit(payload);

    const result =
      response && typeof response === "object"
        ? response as Record<string, unknown>
        : {};

    const body =
      result.body && typeof result.body === "object"
        ? result.body as Record<string, unknown>
        : {};

    const errors = Array.isArray(body.errors)
      ? body.errors
      : [];

    const errorCodes = errors
      .slice(0, 10)
      .map((item: unknown) => {
        if (!item || typeof item !== "object") return "";
        const code = String(
          (item as Record<string, unknown>).code ?? ""
        );
        return /^[0-9]{7}$/.test(code) ? code : "";
      })
      .filter(Boolean);

    console.info(JSON.stringify({
      event: "commercial_supplier_submission",
      transaction_id: sale.transaction_id,
      external_reference: sale.supplier_external_reference,
      http_status: typeof result.httpStatus === "number"
        ? result.httpStatus
        : null,
      http_ok: result.ok === true,
      supplier_error_codes: errorCodes,
    }));
  } catch {
    console.warn(JSON.stringify({
      event: "commercial_supplier_submission_exception",
      transaction_id: sale.transaction_id,
      external_reference: sale.supplier_external_reference,
      classification: "submission_outcome_unknown",
    }));

    // The supplier may have accepted the request.
    // Continue to authoritative lookup.
  }

  try {
    const lookup = await dependencies.lookup(
      sale.supplier_external_reference,
    );

    const decision = interpretCommercialSupplierOutcome(
      lookup,
      sale.supplier_external_reference,
    );

    console.info(JSON.stringify({
      event: "commercial_supplier_lookup",
      transaction_id: sale.transaction_id,
      external_reference: sale.supplier_external_reference,
      decision: decision.action,
    }));

    if (decision.action === "hold") {
      return {
        transaction_id: sale.transaction_id,
        status: "processing",
        submitted: true,
        reconciliation_required: true,
      };
    }

    const outcome =
      decision.action === "capture"
        ? "completed"
        : "failed";

    await dependencies.settle(
      sale.transaction_id,
      sale.supplier_external_reference,
      decision.supplierTransactionId,
      outcome,
    );

    return {
      transaction_id: sale.transaction_id,
      status: outcome,
      submitted: true,
      reconciliation_required: false,
    };
  } catch {
    return {
      transaction_id: sale.transaction_id,
      status: "processing",
      submitted: true,
      reconciliation_required: true,
    };
  }
}
