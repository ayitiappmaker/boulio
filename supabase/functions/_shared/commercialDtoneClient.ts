import {
  callDtOne,
  callDtOneStatusLookup,
  type DtOnePayload,
} from "./dtoneClient.ts";

import {
  getCommercialDtoneConfig,
  type CommercialSupplierEnvironment,
} from "./commercialDtoneConfig.ts";

export async function submitCommercialDtone(
  payload: DtOnePayload,
  environment: CommercialSupplierEnvironment,
) {
  const config = getCommercialDtoneConfig(environment);

  return await callDtOne(
    payload,
    config,
    "error",
  );
}

export async function lookupCommercialDtone(
  externalId: string,
  environment: CommercialSupplierEnvironment,
) {
  const config = getCommercialDtoneConfig(environment);

  return await callDtOneStatusLookup(
    externalId,
    config,
    "error",
  );
}
