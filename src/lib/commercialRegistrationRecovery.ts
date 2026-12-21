import type { CommercialRegistration } from './commercial';
import type { RegistrationDraftState } from './commercialRegistrationDraft';

export function registrationAction(state: RegistrationDraftState | null, explicitRetry: boolean): 'proceed' | 'recover' | 'awaiting' {
  if (state === 'awaiting_verification') return 'awaiting';
  if (state && state !== 'definite_failure' && !explicitRetry) return 'recover';
  return 'proceed';
}

export function protectedRegistration(
  existing: { registration: CommercialRegistration; state: RegistrationDraftState } | null,
  candidate: CommercialRegistration,
): CommercialRegistration {
  return existing && existing.state !== 'definite_failure' ? existing.registration : candidate;
}
