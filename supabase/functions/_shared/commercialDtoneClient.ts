import {
  callDtOne,
  callDtOneStatusLookup,
  type DtOnePayload,
} from "./dtoneClient.ts";

import {
  getCommercialDtoneConfig,
} from "./commercialDtoneConfig.ts";

export async function submitCommercialDtone(
  payload: DtOnePayload,
) {
  const config = getCommercialDtoneConfig();

  return await callDtOne(
    payload,
    config,
    "error",
  );
}

export async function lookupCommercialDtone(
  externalId: string,
) {
  const config = getCommercialDtoneConfig();

  return await callDtOneStatusLookup(
    externalId,
    config,
    "error",
  );
}
