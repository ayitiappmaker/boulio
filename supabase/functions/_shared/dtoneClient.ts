// Shared DT One HTTP transport.

export type DtOneConfigOk = {
  ok: true;
  baseUrl: string;
  username: string;
  password: string;
  transactionsPath: string;
  transactionLookupPath: string;
};

export type DtOnePayload = {
  product_id: string;
  credit_party_identifier: {
    mobile_number: string;
  };
  external_id: string;
  auto_confirm: true;
  calculation_mode?: "SOURCE_AMOUNT";
  source?: {
    unit_type: "CURRENCY";
    unit: "USD";
    amount: number;
  };
};

export function getDtoneConfig() {
  const baseUrl = normalizeUrlBase(Deno.env.get("DTONE_API_BASE_URL"));
  const username = Deno.env.get("DTONE_API_USERNAME")?.trim();
  const password = Deno.env.get("DTONE_API_PASSWORD")?.trim();
  const transactionsPath = normalizeUrlPath(
    Deno.env.get("DTONE_TRANSACTIONS_PATH"),
    "/transactions",
  );
  const transactionLookupPath = normalizeUrlPath(
    Deno.env.get("DTONE_TRANSACTION_LOOKUP_PATH"),
    "/transactions",
  );

  if (!baseUrl || !username || !password) {
    return {
      ok: false as const,
      message: "DT One live fulfillment is not configured.",
    };
  }

  return {
    ok: true as const,
    baseUrl,
    username,
    password,
    transactionsPath,
    transactionLookupPath,
  };
}

export async function callDtOne(
  payload: DtOnePayload,
  config: DtOneConfigOk,
  redirect: RequestRedirect = "follow",
) {
  const controller = new AbortController();
  const endpoint = buildUrl(config.baseUrl, config.transactionsPath);
  const timeoutId = setTimeout(
    () => controller.abort("DT One request timed out after 20 seconds."),
    20_000,
  );

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: buildBasicAuthHeader(config.username, config.password),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect,
    });

    const rawText = await response.text().catch(() => "");
    const parsedBody = parseJsonRecord(rawText);

    return {
      httpStatus: response.status,
      ok: response.ok,
      body: parsedBody,
      rawText,
      endpoint,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function callDtOneStatusLookup(
  lookupReference: string,
  config: DtOneConfigOk,
  redirect: RequestRedirect = "follow",
) {
  const controller = new AbortController();
  const endpoint = buildUrlWithQuery(
    config.baseUrl,
    config.transactionLookupPath,
    `external_id=${encodeURIComponent(lookupReference)}`,
  );
  const timeoutId = setTimeout(
    () => controller.abort("DT One request timed out after 20 seconds."),
    20_000,
  );

  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: buildBasicAuthHeader(config.username, config.password),
        Accept: "application/json",
      },
      signal: controller.signal,
      redirect,
    });

    const rawText = await response.text().catch(() => "");
    const parsedBody = parseJsonValue(rawText);
    const totalHeader = response.headers.get("x-total");
    let totalCount: number | null = null;
    let totalHeaderInvalid = false;
    if (totalHeader !== null && totalHeader.trim() !== "") {
      if (/^\d+$/.test(totalHeader.trim())) {
        totalCount = Number(totalHeader.trim());
      } else {
        totalHeaderInvalid = true;
      }
    }

    return {
      httpStatus: response.status,
      ok: response.ok,
      body: parsedBody,
      rawText,
      endpoint,
      totalCount,
      totalHeaderInvalid,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export function buildBasicAuthHeader(username: string, password: string) {
  const encoded = btoa(`${username}:${password}`);
  return `Basic ${encoded}`;
}

export function parseJsonRecord(value: string): Record<string, unknown> | null {
  if (!value.trim()) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }

    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function parseJsonValue(value: string): unknown | null {
  if (!value.trim()) {
    return null;
  }

  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

export function normalizeUrlBase(value: string | undefined | null) {
  const trimmed = value?.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const url = new URL(trimmed);
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

export function normalizeUrlPath(
  value: string | undefined | null,
  fallback: string,
) {
  const trimmed = value?.trim() || fallback;
  const withoutLeading = trimmed.replace(/^\/+/, "");
  const withoutTrailing = withoutLeading.replace(/\/+$/, "");
  return `/${withoutTrailing}`;
}

export function buildUrl(baseUrl: string, path: string) {
  return `${baseUrl}${path}`;
}

export function buildUrlWithQuery(baseUrl: string, path: string, query: string) {
  return `${baseUrl}${path}?${query}`;
}
