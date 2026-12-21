export type WebLoginDestination =
  '/account' | '/business' | '/business/login';

export async function resolveWebLoginDestination(
  loadCommercialAccounts: () => Promise<readonly unknown[]>,
  hasRegistrationDraft: boolean,
): Promise<WebLoginDestination> {
  let accounts: readonly unknown[];

  try {
    accounts = await loadCommercialAccounts();
    if (!Array.isArray(accounts)) {
      throw new Error('INVALID_COMMERCIAL_ACCOUNTS');
    }
  } catch {
    throw new Error('ACCOUNT_LOOKUP_UNAVAILABLE');
  }

  if (hasRegistrationDraft) return '/business/login';
  return accounts.length > 0 ? '/business' : '/account';
}
