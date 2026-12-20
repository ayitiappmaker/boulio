import test from "node:test";
import assert from "node:assert/strict";

const env = new Map([
  ["DTONE_API_BASE_URL", "https://preprod-dvs-api.dtone.com/v1"],
  ["DTONE_API_USERNAME", "synthetic-user"],
  ["DTONE_API_PASSWORD", "synthetic-password"],
  ["DTONE_TRANSACTION_LOOKUP_PATH", "/transactions"],
]);

globalThis.Deno = {
  env: {
    get: (key) => env.get(key),
  },
};

const {
  getCommercialDtoneConfig,
  assertCommercialDtoneConfig,
} = await import(
  "../supabase/functions/_shared/commercialDtoneConfig.ts"
);

globalThis.fetch = async () => {
  throw new Error("UNEXPECTED_NETWORK_REQUEST");
};

test("Preproduction configuration accepted", () => {
  const config = getCommercialDtoneConfig("preproduction");
  assert.equal(config.baseUrl,
    "https://preprod-dvs-api.dtone.com/v1");
  assert.equal(config.transactionsPath, "/async/transactions");
  assert.equal(config.transactionLookupPath, "/transactions");
});

test("Production configuration blocked", () => {
  assert.throws(
    () => getCommercialDtoneConfig("production"),
    /COMMERCIAL_PRODUCTION_SUPPLIER_NOT_VERIFIED/
  );
});

test("Unknown environment rejected", () => {
  assert.throws(
    () => getCommercialDtoneConfig("unknown"),
    /COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED/
  );
});

test("Mismatched endpoint rejected", () => {
  const config = getCommercialDtoneConfig("preproduction");
  assert.throws(
    () => assertCommercialDtoneConfig({
      ...config,
      baseUrl: "https://invalid.example/v1",
    }),
    /COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED/
  );
});

test("Invalid submission path rejected", () => {
  const config = getCommercialDtoneConfig("preproduction");
  assert.throws(
    () => assertCommercialDtoneConfig({
      ...config,
      transactionsPath: "/invalid",
    }),
    /COMMERCIAL_SUPPLIER_PATH_BLOCKED/
  );
});

test("Invalid lookup path rejected", () => {
  const config = getCommercialDtoneConfig("preproduction");
  assert.throws(
    () => assertCommercialDtoneConfig({
      ...config,
      transactionLookupPath: "/invalid",
    }),
    /COMMERCIAL_SUPPLIER_PATH_BLOCKED/
  );
});

test("Missing credentials rejected", () => {
  const password = env.get("DTONE_API_PASSWORD");
  env.delete("DTONE_API_PASSWORD");

  try {
    assert.throws(
      () => getCommercialDtoneConfig("preproduction"),
      /COMMERCIAL_SUPPLIER_NOT_CONFIGURED/
    );
  } finally {
    env.set("DTONE_API_PASSWORD", password);
  }
});

const {
  submitCommercialDtone,
  lookupCommercialDtone,
} = await import(
  "../supabase/functions/_shared/commercialDtoneClient.ts"
);

test("Production submission blocked before HTTP request", async () => {
  await assert.rejects(
    () => submitCommercialDtone({}, "production"),
    /COMMERCIAL_PRODUCTION_SUPPLIER_NOT_VERIFIED/
  );
});

test("Production lookup blocked before HTTP request", async () => {
  await assert.rejects(
    () => lookupCommercialDtone("synthetic-reference", "production"),
    /COMMERCIAL_PRODUCTION_SUPPLIER_NOT_VERIFIED/
  );
});

test("Unknown submission environment rejected", async () => {
  await assert.rejects(
    () => submitCommercialDtone({}, "unknown"),
    /COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED/
  );
});

test("Unknown lookup environment rejected", async () => {
  await assert.rejects(
    () => lookupCommercialDtone("synthetic-reference", "unknown"),
    /COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED/
  );
});

test("Preproduction submission and lookup route correctly", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];

  globalThis.fetch = async (url, options) => {
    requests.push({
      url: String(url),
      method: options.method,
      redirect: options.redirect,
      authorization: options.headers.Authorization,
    });

    return new Response("[]", {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "X-Total": "0",
      },
    });
  };

  try {
    await submitCommercialDtone({
      product_id: "synthetic-product",
      credit_party_identifier: {
        mobile_number: "50937000000",
      },
      external_id: "synthetic-reference",
      auto_confirm: true,
    }, "preproduction");

    await lookupCommercialDtone(
      "synthetic-reference",
      "preproduction"
    );

    assert.equal(requests.length, 2);

    assert.equal(requests[0].url,
      "https://preprod-dvs-api.dtone.com/v1/async/transactions");
    assert.equal(requests[0].method, "POST");

    assert.equal(requests[1].url,
      "https://preprod-dvs-api.dtone.com/v1/transactions?external_id=synthetic-reference");
    assert.equal(requests[1].method, "GET");

    for (const request of requests) {
      assert.equal(request.redirect, "error");
      assert.equal(
        request.authorization,
        "Basic " + Buffer.from(
          "synthetic-user:synthetic-password"
        ).toString("base64")
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
