import { platformStorage } from '@/lib/storage';

const STORAGE_KEY = 'boulio.commercial.recovery.v1';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export async function saveCommercialRecoveryIntent(
  email: string
): Promise<void> {
  await platformStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      email: email.trim().toLowerCase(),
      createdAt: Date.now(),
    })
  );
}

export async function hasCommercialRecoveryIntent(
  authenticatedEmail: string
): Promise<boolean> {
  const raw = await platformStorage.getItem(STORAGE_KEY);

  if (!raw) return false;

  try {
    const intent = JSON.parse(raw);
    const age = Date.now() - intent.createdAt;

    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > MAX_AGE_MS
    ) {
      await clearCommercialRecoveryIntent();
      return false;
    }

    return (
      intent.email ===
      authenticatedEmail.trim().toLowerCase()
    );
  } catch {
    return false;
  }
}

export async function clearCommercialRecoveryIntent() {
  await platformStorage.removeItem(STORAGE_KEY);
}
