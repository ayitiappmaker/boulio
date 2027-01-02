type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("INVALID_RANGED_RESPONSE");
  }

  return value as RecordValue;
}

function positiveAmount(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= 0
  ) {
    throw new Error("INVALID_RANGED_AMOUNT");
  }

  return value;
}

function usdCents(value: unknown, allowZero = false): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    (!allowZero && value === 0)
  ) {
    throw new Error("INVALID_SUPPLIER_PRICE");
  }

  if (!/^\d+(\.\d{1,2})?$/.test(String(value))) {
    throw new Error("UNSUPPORTED_SUPPLIER_PRICE_PRECISION");
  }

  const cents = Math.round(value * 100);

  if (!Number.isSafeInteger(cents)) {
    throw new Error("INVALID_SUPPLIER_PRICE");
  }

  return cents;
}

function currencyAmount(
  value: unknown,
  currency: string,
): number {
  const entry = record(value);

  if (
    entry.unit !== currency ||
    entry.unit_type !== "CURRENCY"
  ) {
    throw new Error("INVALID_RANGED_CURRENCY");
  }

  return positiveAmount(entry.amount);
}

export type ExpectedRangedQuote = {
  supplierProductId: "42439" | "11213";
  externalId: string;
  recipientPhone: string;
  requestedSourceUsd: number;
};

export function parseCommercialRangedQuote(
  response: unknown,
  expected: ExpectedRangedQuote,
  now = Date.now(),
) {
  const body = record(response);
  const product = record(body.product);
  const status = record(body.status);
  const statusClass = record(status.class);
  const recipient = record(body.credit_party_identifier);

  if (
    String(product.id) !== expected.supplierProductId ||
    product.type !== "RANGED_VALUE_RECHARGE" ||
    body.external_id !== expected.externalId ||
    recipient.mobile_number !== expected.recipientPhone
  ) {
    throw new Error("RANGED_QUOTE_IDENTITY_MISMATCH");
  }

  if (
    statusClass.id !== 1 ||
    status.message !== "CREATED" ||
    body.confirmation_date != null
  ) {
    throw new Error("RANGED_QUOTE_NOT_UNCONFIRMED");
  }

  const expiresAt = Date.parse(
    String(body.confirmation_expiration_date)
  );

  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    throw new Error("RANGED_QUOTE_EXPIRED");
  }

  const requested = record(body.requested_values);
  const adjusted = record(body.adjusted_values);

  const requestedSourceUsd = currencyAmount(
    requested.source, "USD"
  );

  if (requestedSourceUsd !== expected.requestedSourceUsd) {
    throw new Error("RANGED_SOURCE_AMOUNT_MISMATCH");
  }

  const sourceUsd = currencyAmount(adjusted.source, "USD");
  const recipientHtg = currencyAmount(adjusted.destination, "HTG");

  const prices = record(body.prices);
  const wholesale = record(prices.wholesale);

  if (
    wholesale.unit !== "USD" ||
    wholesale.unit_type !== "CURRENCY"
  ) {
    throw new Error("INVALID_SUPPLIER_CURRENCY");
  }

  const supplierCostCents = usdCents(wholesale.amount);
  const supplierFeeCents = usdCents(wholesale.fee, true);
  const totalSupplierCostCents =
    supplierCostCents + supplierFeeCents;

  if (
    !Number.isSafeInteger(totalSupplierCostCents) ||
    !Number.isSafeInteger(body.id) ||
    Number(body.id) <= 0
  ) {
    throw new Error("INVALID_RANGED_RESPONSE");
  }

  return {
    supplierTransactionId: String(body.id),
    externalId: expected.externalId,
    sourceUsd,
    recipientHtg,
    supplierCostCents,
    supplierFeeCents,
    totalSupplierCostCents,
    expiresAt,
  };
}
