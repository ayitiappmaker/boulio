const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CommercialSaleRequest = {
  account_id: string;
  request_id: string;
  product_id: string;
  recipient_phone: string;
  confirmed_carrier: "Digicel" | "Natcom";
  recipient_confirmed: true;
  expected_purchase_cents: number | null;
  expected_selling_cents: number;
};

const allowedFields = new Set([
  "account_id",
  "request_id",
  "product_id",
  "recipient_phone",
  "confirmed_carrier",
  "recipient_confirmed",
  "expected_purchase_cents",
  "expected_selling_cents",
]);

export function validateCommercialSaleRequest(
  input: unknown,
): CommercialSaleRequest {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    throw new Error("INVALID_SALE_REQUEST");
  }

  const body = input as Record<string, unknown>;

  if (Object.keys(body).some(
    (key) => !allowedFields.has(key)
  )) {
    throw new Error("INVALID_SALE_FIELDS");
  }

  for (const field of [
    "account_id",
    "request_id",
    "product_id",
  ]) {
    const value = body[field];

    if (
      typeof value !== "string" ||
      !uuidPattern.test(value)
    ) {
      throw new Error("INVALID_SALE_IDENTIFIER");
    }
  }

  if (
    typeof body.recipient_phone !== "string" ||
    !/^\+509[0-9]{8}$/.test(body.recipient_phone)
  ) {
    throw new Error("INVALID_RECIPIENT_PHONE");
  }

  if (
    body.confirmed_carrier !== "Digicel" &&
    body.confirmed_carrier !== "Natcom"
  ) {
    throw new Error("CARRIER_CONFIRMATION_REQUIRED");
  }

  if (body.recipient_confirmed !== true) {
    throw new Error("RECIPIENT_CONFIRMATION_REQUIRED");
  }

  const purchase = body.expected_purchase_cents;
  const selling = body.expected_selling_cents;

  if (
    typeof selling !== "number" ||
    !Number.isSafeInteger(selling) ||
    selling <= 0 ||
    (
      purchase !== null &&
      (
        typeof purchase !== "number" ||
        !Number.isSafeInteger(purchase) ||
        purchase <= 0 ||
        selling < purchase
      )
    )
  ) {
    throw new Error("INVALID_SALE_PRICING");
  }

  return body as CommercialSaleRequest;
}
