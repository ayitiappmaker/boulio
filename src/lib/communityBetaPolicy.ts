export function acceptCommunityAvailability(
  data: unknown,
  error: unknown,
): boolean {
  return !error && data === true;
}
