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

export function getCommercialDtoneConfig(): DtOneConfigOk {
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
