export type CommercialSignupFailure = 'definite_failure' | 'uncertain';

export function classifyCommercialSignupFailure(status: number | undefined): CommercialSignupFailure {
  return status === 400 || status === 422 ? 'definite_failure' : 'uncertain';
}

export class CommercialSignupError extends Error {
  readonly outcome: CommercialSignupFailure;
  constructor(outcome: CommercialSignupFailure) {
    super('COMMERCIAL_SIGNUP_UNAVAILABLE');
    this.outcome = outcome;
  }
}
