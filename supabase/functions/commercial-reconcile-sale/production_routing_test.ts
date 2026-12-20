Deno.test("production recovery checks database environment before mocked supplier lookup", async () => {
  const originalServe = Deno.serve;
  const originalFetch = globalThis.fetch;
  const keys = [
    "COMMERCIAL_SANDBOX_RECOVERY_ENABLED", "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY", "FULFILLMENT_ADMIN_SECRET",
    "DTONE_API_BASE_URL", "DTONE_API_USERNAME", "DTONE_API_PASSWORD",
    "DTONE_TRANSACTIONS_PATH", "DTONE_TRANSACTION_LOOKUP_PATH",
  ];
  const original = new Map(keys.map((key) => [key, Deno.env.get(key)]));
  let handler: ((request: Request) => Promise<Response>) | undefined;
  let databaseEnvironment = "preproduction";
  let supplierLookups = 0;
  let settlements = 0;
  const transactionId = "81327f9a-09ef-4e36-88da-9bffadd07085";
  const externalId = "a31ea364-f903-4b9b-95ab-07d3071c820b";

  try {
    Deno.env.set("COMMERCIAL_SANDBOX_RECOVERY_ENABLED", "false");
    Deno.env.set("SUPABASE_URL", "https://local.invalid");
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "mock-service-key");
    Deno.env.set("FULFILLMENT_ADMIN_SECRET", "mock-admin-secret");
    Deno.env.set("DTONE_API_BASE_URL", "https://dvs-api.dtone.com/v1");
    Deno.env.set("DTONE_API_USERNAME", "mock-user");
    Deno.env.set("DTONE_API_PASSWORD", "mock-password");
    Deno.env.set("DTONE_TRANSACTIONS_PATH", "/sync/transactions");
    Deno.env.set("DTONE_TRANSACTION_LOOKUP_PATH", "/transactions");
    Deno.serve = ((fn: typeof handler) => {
      handler = fn;
      return {};
    }) as unknown as typeof Deno.serve;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.startsWith("https://local.invalid/rest/v1/commercial_transactions?")) {
        return Response.json([{
          id: transactionId, status: "processing", supplier: "dtone",
          supplier_environment: "production",
          supplier_external_reference: externalId,
          supplier_transaction_id: null,
        }]);
      }
      if (url === "https://local.invalid/rest/v1/rpc/commercial_recovery_environment") {
        return Response.json(databaseEnvironment);
      }
      if (url === `https://dvs-api.dtone.com/v1/transactions?external_id=${externalId}`) {
        supplierLookups++;
        return new Response(JSON.stringify([{
          id: "mock-supplier-id", external_id: externalId, status: "COMPLETED",
        }]), { status: 200, headers: { "x-total": "1" } });
      }
      if (url === "https://local.invalid/rest/v1/rpc/commercial_record_supplier_outcome") {
        settlements++;
        return Response.json("bd3ef226-0206-498e-8d0a-53b44e0f39e8");
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    await import("./index.ts");
    if (!handler) throw new Error("Recovery handler missing");
    const request = () => new Request("https://local.invalid/functions/v1/commercial-reconcile-sale", {
      method: "POST",
      headers: {
        Authorization: "Bearer mock-service-key",
        "x-fulfillment-admin-secret": "mock-admin-secret",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ transaction_id: transactionId }),
    });
    const blocked = await handler(request());
    if (blocked.status !== 409 || supplierLookups !== 0 || settlements !== 0) {
      throw new Error("Cross-environment recovery reached supplier");
    }
    databaseEnvironment = "production";
    const recovered = await handler(request());
    const body = await recovered.json();
    if (recovered.status !== 200 || body.status !== "completed" ||
      Number(supplierLookups) !== 1 || Number(settlements) !== 1) {
      throw new Error(`Production recovery failed: ${JSON.stringify(body)}`);
    }
  } finally {
    Deno.serve = originalServe;
    globalThis.fetch = originalFetch;
    for (const [key, value] of original) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});
