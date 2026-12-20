export function canCheckCommunityBeta(isDevelopment: boolean, channel: string | null, flag: string): boolean {
  return !isDevelopment && channel === 'beta' && flag === 'true';
}

export function acceptCommunityEligibility(data: unknown, error: unknown): boolean {
  return !error && data === true;
}
