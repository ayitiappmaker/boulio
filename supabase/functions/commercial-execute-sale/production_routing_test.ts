Deno.test("production execution validates config before preparation without sandbox flag", async () => {
  const originalServe = Deno.serve;
  const originalFetch = globalThis.fetch;
  const keys = [
    "COMMERCIAL_SANDBOX_SALES_ENABLED", "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY", "DTONE_API_BASE_URL",
    "DTONE_API_USERNAME", "DTONE_API_PASSWORD",
    "DTONE_TRANSACTIONS_PATH", "DTONE_TRANSACTION_LOOKUP_PATH",
  ];
  const original = new Map(keys.map((key) => [key, Deno.env.get(key)]));
  let handler: ((request: Request) => Promise<Response>) | undefined;
  let prepares = 0;
  let supplierCalls = 0;
  try {
    Deno.env.set("COMMERCIAL_SANDBOX_SALES_ENABLED", "false");
    Deno.env.set("SUPABASE_URL", "https://local.invalid");
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "mock-key");
    Deno.env.set("DTONE_API_BASE_URL", "https://preprod-dvs-api.dtone.com/v1");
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
      if (url === "https://local.invalid/auth/v1/user") {
        return Response.json({ id: "dd7e6373-5701-4802-a1f6-952b8a9ace0c" });
      }
      if (url === "https://local.invalid/rest/v1/rpc/commercial_sale_environment") {
        return Response.json("production");
      }
      if (url === "https://local.invalid/rest/v1/rpc/commercial_prepare_sale") {
        prepares++;
        return Response.json({
          transaction_id: "81327f9a-09ef-4e36-88da-9bffadd07085",
          status: "reserved", submission_authorized: false,
          supplier_environment: "production",
        });
      }
      supplierCalls++;
      throw new Error(`Unexpected request: ${url}`);
    };
    await import("./index.ts");
    if (!handler) throw new Error("Execution handler missing");
    const request = () => new Request("https://local.invalid/functions/v1/commercial-execute-sale", {
      method: "POST",
      headers: { Authorization: "Bearer mock-user", "Content-Type": "application/json" },
      body: JSON.stringify({
        account_id: "e5da6f0f-0045-4a87-94b9-bb31466b5831",
        request_id: crypto.randomUUID(),
        product_id: "1c5d203c-582f-443e-911f-9255fd16ce36",
        recipient_phone: "+50937000100", confirmed_carrier: "Digicel",
        recipient_confirmed: true, expected_purchase_cents: 171,
        expected_selling_cents: 371,
      }),
    });
    const blocked = await handler(request());
    if (blocked.status !== 503 || (await blocked.json()).code !== "SUPPLIER_UNAVAILABLE" ||
      prepares !== 0 || supplierCalls !== 0) {
      throw new Error("Mismatched production configuration reached preparation");
    }
    Deno.env.set("DTONE_API_BASE_URL", "https://dvs-api.dtone.com/v1");
    const prepared = await handler(request());
    const body = await prepared.json();
    if (prepared.status !== 202 || body.ok !== true ||
      Number(prepares) !== 1 || Number(supplierCalls) !== 0) {
      throw new Error(`Production preparation boundary failed: ${JSON.stringify(body)}`);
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
