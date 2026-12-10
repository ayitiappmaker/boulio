export type CustomerKind = 'guest' | 'registered';
export type PayingRelationship = 'first' | 'returning';

export function customerKindFromSession(isAnonymous: boolean | undefined): CustomerKind {
  return isAnonymous ? 'guest' : 'registered';
}

export function payingRelationship(paidOrderCount: number): PayingRelationship {
  return paidOrderCount > 1 ? 'returning' : 'first';
}

export function customerIdentity(input: { userId: string; customerKind: CustomerKind }) {
  return {
    distinctId: input.userId,
    properties: {
      customer_kind: input.customerKind,
    },
  };
}
