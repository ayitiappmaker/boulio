import {
  getDtoneConfig,
  type DtOneConfigOk,
} from "./dtoneClient.ts";

export const COMMERCIAL_DTONE_BASE_URLS = {
  preproduction: "https://preprod-dvs-api.dtone.com/v1",
  production: "https://dvs-api.dtone.com/v1",
} as const;

export function assertCommercialDtoneConfig(
  config: DtOneConfigOk,
  environment: CommercialSupplierEnvironment,
): DtOneConfigOk {
  if (
    config.baseUrl !== COMMERCIAL_DTONE_BASE_URLS[environment]
  ) {
    throw new Error(
      "COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED",
    );
  }

  if (
    config.transactionsPath !== (
      environment === "production"
        ? "/sync/transactions"
        : "/async/transactions"
    ) ||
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
  if (environment !== "preproduction" && environment !== "production") {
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

  return assertCommercialDtoneConfig(config, environment);
}
