import { executePreparedCommercialSale } from "./commercialSaleExecution.ts";

Deno.test("prepared sales use mocked supplier submission in either environment", async () => {
  for (const environment of ["preproduction", "production"]) {
    let submissions = 0;
    let settlements = 0;
    const sale = {
      transaction_id: "81327f9a-09ef-4e36-88da-9bffadd07085",
      status: "processing",
      submission_authorized: true,
      supplier_environment: environment,
      supplier_product_id: "mock-product",
      supplier_external_reference: "a31ea364-f903-4b9b-95ab-07d3071c820b",
      recipient_phone: "+50912345678",
    };
    const result = await executePreparedCommercialSale(sale, {
      submit: async (payload) => {
        if (payload.product_id !== "mock-product") throw new Error("Wrong product");
        submissions++;
        return { ok: true, httpStatus: 200, body: {} };
      },
      lookup: async (externalId) => ({
        kind: "transaction", disposition: "delivered",
        externalId, transactionId: "mock-supplier-id", statusSummary: "COMPLETED",
      }),
      settle: async () => {
        settlements++;
      },
    });
    if (result.status !== "completed" || submissions !== 1 || settlements !== 1) {
      throw new Error(`Mock execution failed for ${environment}`);
    }
  }
});
