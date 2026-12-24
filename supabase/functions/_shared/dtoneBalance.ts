import {
  getDtoneConfig,
  buildBasicAuthHeader,
} from "./dtoneClient.ts";

import {
  COMMERCIAL_DTONE_BASE_URLS,
} from "./commercialDtoneConfig.ts";

export async function fetchDtoneBalance() {
  const config = getDtoneConfig();

  if (!config.ok) {
    throw new Error("SUPPLIER_NOT_CONFIGURED");
  }

  const environment =
    config.baseUrl === COMMERCIAL_DTONE_BASE_URLS.preproduction
      ? "preproduction"
      : config.baseUrl === COMMERCIAL_DTONE_BASE_URLS.production
        ? "production"
        : null;

  if (!environment) {
    throw new Error("SUPPLIER_ENVIRONMENT_BLOCKED");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);

  try {
    const response = await fetch(config.baseUrl + "/balances", {
      method: "GET",
      headers: {
        Authorization: buildBasicAuthHeader(
          config.username,
          config.password,
        ),
        Accept: "application/json",
      },
      redirect: "error",
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error("SUPPLIER_BALANCE_UNAVAILABLE");
    }

    const payload: unknown = await response.json();
    const rows = Array.isArray(payload) ? payload : [payload];

    if (!rows.length || rows.length > 100) {
      throw new Error("INVALID_SUPPLIER_BALANCE");
    }

    const ids = new Set<number>();

    const balances = rows.map((row) => {
      if (
        !row ||
        typeof row !== "object" ||
        !Number.isSafeInteger(row.id) ||
        row.id <= 0 ||
        ids.has(row.id) ||
        row.unit_type !== "CURRENCY" ||
        typeof row.unit !== "string" ||
        !/^[A-Z]{3}$/.test(row.unit) ||
        ![row.available, row.holding, row.credit_limit]
          .every((value) =>
            typeof value === "number" &&
            Number.isFinite(value)
          )
      ) {
        throw new Error("INVALID_SUPPLIER_BALANCE");
      }

      ids.add(row.id);

      return {
        id: row.id as number,
        unit: row.unit as string,
        available: row.available as number,
        holding: row.holding as number,
        credit_limit: row.credit_limit as number,
      };
    });

    return {
      supplier: "dtone" as const,
      environment,
      retrieved_at: new Date().toISOString(),
      balances,
    };
  } finally {
    clearTimeout(timeout);
  }
}
