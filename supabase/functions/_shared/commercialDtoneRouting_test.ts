import {
  getCommercialDtoneConfig,
} from "./commercialDtoneConfig.ts";
import {
  lookupCommercialDtone,
  submitCommercialDtone,
} from "./commercialDtoneClient.ts";

Deno.test("commercial DT One routing stays in the configured environment", async () => {
  const keys = [
    "DTONE_API_BASE_URL",
    "DTONE_API_USERNAME",
    "DTONE_API_PASSWORD",
    "DTONE_TRANSACTIONS_PATH",
    "DTONE_TRANSACTION_LOOKUP_PATH",
  ];
  const original = new Map(keys.map((key) => [key, Deno.env.get(key)]));
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    return new Response(JSON.stringify([{ id: "test", status: "COMPLETED" }]), {
      status: 200,
      headers: { "x-total": "1" },
    });
  };

  try {
    Deno.env.set("DTONE_API_USERNAME", "mock-user");
    Deno.env.set("DTONE_API_PASSWORD", "mock-password");
    Deno.env.set("DTONE_TRANSACTION_LOOKUP_PATH", "/transactions");
    const payload = {
      product_id: "mock-product",
      credit_party_identifier: { mobile_number: "+50912345678" },
      external_id: "mock-reference",
      auto_confirm: true as const,
    };

    Deno.env.set("DTONE_API_BASE_URL", "https://preprod-dvs-api.dtone.com/v1");
    Deno.env.set("DTONE_TRANSACTIONS_PATH", "/async/transactions");
    getCommercialDtoneConfig("preproduction");
    await submitCommercialDtone(payload, "preproduction");
    await lookupCommercialDtone("mock-reference", "preproduction");
    if (calls[0]?.url !== "https://preprod-dvs-api.dtone.com/v1/async/transactions" ||
      calls[1]?.url !== "https://preprod-dvs-api.dtone.com/v1/transactions?external_id=mock-reference") {
      throw new Error("Preproduction routes changed");
    }
    try {
      getCommercialDtoneConfig("production");
      throw new Error("Production accepted preproduction credentials");
    } catch (error) {
      if ((error as Error).message !== "COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED") throw error;
    }

    Deno.env.set("DTONE_API_BASE_URL", "https://dvs-api.dtone.com/v1");
    Deno.env.set("DTONE_TRANSACTIONS_PATH", "/sync/transactions");
    getCommercialDtoneConfig("production");
    await submitCommercialDtone(payload, "production");
    await lookupCommercialDtone("mock-reference", "production");
    if (calls[2]?.url !== "https://dvs-api.dtone.com/v1/sync/transactions" ||
      calls[3]?.url !== "https://dvs-api.dtone.com/v1/transactions?external_id=mock-reference") {
      throw new Error("Production routes changed");
    }
    try {
      getCommercialDtoneConfig("preproduction");
      throw new Error("Preproduction accepted production credentials");
    } catch (error) {
      if ((error as Error).message !== "COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED") throw error;
    }
    Deno.env.set("DTONE_TRANSACTIONS_PATH", "/async/transactions");
    try {
      getCommercialDtoneConfig("production");
      throw new Error("Mismatched production path was accepted");
    } catch (error) {
      if ((error as Error).message !== "COMMERCIAL_SUPPLIER_PATH_BLOCKED") throw error;
    }
    Deno.env.set("DTONE_TRANSACTIONS_PATH", "/sync/transactions");
    Deno.env.set("DTONE_API_PASSWORD", "");
    try {
      getCommercialDtoneConfig("production");
      throw new Error("Missing credentials were accepted");
    } catch (error) {
      if ((error as Error).message !== "COMMERCIAL_SUPPLIER_NOT_CONFIGURED") throw error;
    }
    if (calls.length !== 4) throw new Error("Unexpected supplier request");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of original) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});
