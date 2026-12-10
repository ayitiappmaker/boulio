const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeOptionalEmail(value: string | null | undefined) {
  const email = value?.trim().toLowerCase() ?? '';
  if (!email) {
    return { ok: true as const, email: null };
  }
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return { ok: false as const, email: null };
  }
  return { ok: true as const, email };
}
