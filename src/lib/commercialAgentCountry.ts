export const COMMERCIAL_AGENT_COUNTRIES = {
  US: 'USD',
  HT: 'HTG',
  DO: 'DOP',
  BR: 'BRL',
  CL: 'CLP',
  CA: 'CAD',
} as const;

export type CommercialAgentCountry =
  keyof typeof COMMERCIAL_AGENT_COUNTRIES;

export type CommercialAgentCurrency =
  (typeof COMMERCIAL_AGENT_COUNTRIES)[CommercialAgentCountry];

export function isCommercialAgentCountry(
  value: unknown,
): value is CommercialAgentCountry {
  return typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(
      COMMERCIAL_AGENT_COUNTRIES, value,
    );
}

export function getCommercialAgentCurrency(
  country: CommercialAgentCountry,
): CommercialAgentCurrency {
  return COMMERCIAL_AGENT_COUNTRIES[country];
}
