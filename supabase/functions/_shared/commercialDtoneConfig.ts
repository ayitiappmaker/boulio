import {
  getDtoneConfig,
  type DtOneConfigOk,
} from "./dtoneClient.ts";

export const COMMERCIAL_DTONE_BASE_URL =
  "https://preprod-dvs-api.dtone.com/v1";

export function assertCommercialDtoneConfig(
  config: DtOneConfigOk,
): DtOneConfigOk {
  if (
    config.baseUrl !== COMMERCIAL_DTONE_BASE_URL
  ) {
    throw new Error(
      "COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED",
    );
  }

  if (
    config.transactionsPath !== "/async/transactions" ||
    config.transactionLookupPath !== "/transactions"
  ) {
    throw new Error(
      "COMMERCIAL_SUPPLIER_PATH_BLOCKED",
    );
  }

  return config;
}

export type CommercialSupplierEnvironment =
  "preproduction" | "production";

export function getCommercialDtoneConfig(
  environment: CommercialSupplierEnvironment = "preproduction",
): DtOneConfigOk {
  if (environment === "production") {
    throw new Error(
      "COMMERCIAL_PRODUCTION_SUPPLIER_NOT_VERIFIED",
    );
  }

  if (environment !== "preproduction") {
    throw new Error(
      "COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED",
    );
  }

  const config = getDtoneConfig();

  if (!config.ok) {
    throw new Error(
      "COMMERCIAL_SUPPLIER_NOT_CONFIGURED",
    );
  }

  return assertCommercialDtoneConfig({
    ...config,
    transactionsPath: "/async/transactions",
  });
}
