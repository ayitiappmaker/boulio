export type FundingRecovery = {
  requestId: string;
  fundingId: string | null;
  cents: number;
  submissionStarted: boolean;
};

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function storageKey(
  userId: string,
  accountId: string
): string {
  if (!UUID.test(userId) || !UUID.test(accountId)) {
    throw new Error('INVALID_FUNDING_RECOVERY_IDENTITY');
  }

  return `boulio:commercial:funding:v1:${userId}:${accountId}`;
}

function valid(record: unknown): record is FundingRecovery {
  if (!record || typeof record !== 'object') {
    return false;
  }

  const r = record as FundingRecovery;

  return (
    typeof r.requestId === 'string' &&
    UUID.test(r.requestId) &&
    (
      r.fundingId === null ||
      (
        typeof r.fundingId === 'string' &&
        UUID.test(r.fundingId)
      )
    ) &&
    Number.isSafeInteger(r.cents) &&
    r.cents >= 2500 &&
    r.cents <= 50000 &&
    typeof r.submissionStarted === 'boolean' &&
    (!r.submissionStarted || r.fundingId !== null)
  );
}

export function loadFundingRecovery(
  userId: string,
  accountId: string
): FundingRecovery | null {
  const raw = localStorage.getItem(
    storageKey(userId, accountId)
  );

  if (raw === null) return null;

  const record: unknown = JSON.parse(raw);

  if (!valid(record)) {
    throw new Error('INVALID_FUNDING_RECOVERY');
  }

  return record;
}

export function saveFundingRecovery(
  userId: string,
  accountId: string,
  record: FundingRecovery
): void {
  if (!valid(record)) {
    throw new Error('INVALID_FUNDING_RECOVERY');
  }

  localStorage.setItem(
    storageKey(userId, accountId),
    JSON.stringify({
      requestId: record.requestId,
      fundingId: record.fundingId,
      cents: record.cents,
      submissionStarted: record.submissionStarted,
    })
  );
}

export function clearFundingRecovery(
  userId: string,
  accountId: string
): void {
  localStorage.removeItem(
    storageKey(userId, accountId)
  );
}
