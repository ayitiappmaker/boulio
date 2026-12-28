Deno.test("Pending purchase constraints return HTTP 409 without supplier execution", async () => {
  const originalServe = Deno.serve;
  const originalFetch = globalThis.fetch;

  let handler: ((request: Request) => Promise<Response>) | undefined;
  let authCalls = 0;
  let prepareCalls = 0;
  let unexpectedCalls = 0;
  let constraint = "commercial_one_unresolved_sale_per_account";


  Deno.env.set("COMMERCIAL_SANDBOX_SALES_ENABLED", "true");
  Deno.env.set("SUPABASE_URL", "https://sandbox.invalid");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-only");
  Deno.env.set("DTONE_API_BASE_URL", "https://preprod-dvs-api.dtone.com/v1");
  Deno.env.set("DTONE_API_USERNAME", "test-only");
  Deno.env.set("DTONE_API_PASSWORD", "test-only");
  Deno.env.set("DTONE_TRANSACTIONS_PATH", "/async/transactions");
  Deno.env.set("DTONE_TRANSACTION_LOOKUP_PATH", "/transactions");

  try {
    Deno.serve = ((fn: typeof handler) => {
      handler = fn;
      return {};
    }) as unknown as typeof Deno.serve;

    globalThis.fetch = async (input) => {
      const url = String(input);

      if (url === "https://sandbox.invalid/auth/v1/user") {
        authCalls++;
        return Response.json({
          id: "dd7e6373-5701-4802-a1f6-952b8a9ace0c",
        });
      }

      if (url === "https://sandbox.invalid/rest/v1/rpc/commercial_sale_environment") {
        return Response.json("preproduction");
      }

      if (url === "https://sandbox.invalid/rest/v1/rpc/commercial_prepare_sale") {
        prepareCalls++;
        return Response.json({
          code: "23505",
          message:
            `duplicate key value violates unique constraint "${constraint}"`,
        }, { status: 409 });
      }

      unexpectedCalls++;
      throw new Error("Unexpected network request");
    };

    await import("./index.ts");

    if (!handler) throw new Error("Endpoint handler not registered");

    for (const [constraintName, expectedCode] of [
      [
        "commercial_one_unresolved_sale_per_account",
        "COMMERCIAL_UNRESOLVED_SALE_EXISTS",
      ],
      [
        "commercial_one_pending_purchase_per_wallet",
        "COMMERCIAL_DUPLICATE_PENDING_PURCHASE",
      ],
    ] as const) {
      constraint = constraintName;
      authCalls = 0;
      prepareCalls = 0;
      unexpectedCalls = 0;

      console.log(`Testing: ${expectedCode}`);

      const response = await handler(new Request(
        "https://sandbox.invalid/commercial-execute-sale",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer test-only",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            account_id: "e5da6f0f-0045-4a87-94b9-bb31466b5831",
            request_id: crypto.randomUUID(),
            product_id: "1c5d203c-582f-443e-911f-9255fd16ce36",
            recipient_phone: "+50937000100",
            confirmed_carrier: "Digicel",
            recipient_confirmed: true,
            expected_purchase_cents: 171,
            expected_selling_cents: 371,
          }),
        },
      ));

      const body = await response.json();

      const checks = [
        [response.status === 409, "HTTP 409 returned"],
        [body.ok === false, "Sale rejected"],
        [
          body.code === expectedCode,
          "Exact business error returned",
        ],
        [authCalls === 1, "Authentication checked once"],
        [prepareCalls === 1, "Preparation attempted once"],
        [unexpectedCalls === 0, "Zero supplier or settlement calls"],
      ] as const;

      for (const [passed, label] of checks) {
        if (!passed) {
          throw new Error(`FAIL: ${label}; ${JSON.stringify(body)}`);
        }
        console.log(`PASS: ${label}`);
      }
    }
  } finally {
    Deno.serve = originalServe;
    globalThis.fetch = originalFetch;
  }
});
