import { platformStorage } from '@/lib/storage';
import type { CommercialRegistration } from '@/lib/commercial';

const STORAGE_KEY = 'boulio.commercial.registration.v1';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

type RegistrationDraft = {
  email: string;
  registration: CommercialRegistration;
  createdAt: number;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function saveRegistrationDraft(
  email: string,
  registration: CommercialRegistration
): Promise<void> {
  const draft: RegistrationDraft = {
    email: normalizeEmail(email),
    registration,
    createdAt: Date.now(),
  };

  await platformStorage.setItem(
    STORAGE_KEY,
    JSON.stringify(draft)
  );
}

export async function getRegistrationDraft(
  authenticatedEmail: string
): Promise<CommercialRegistration | null> {
  const raw = await platformStorage.getItem(STORAGE_KEY);

  if (!raw) return null;

  try {
    const draft = JSON.parse(raw) as RegistrationDraft;

    if (
      !Number.isFinite(draft.createdAt) ||
      Date.now() - draft.createdAt > MAX_AGE_MS ||
      draft.createdAt > Date.now() ||
      !draft.registration?.request_id ||
      !['retailer', 'operator'].includes(
        draft.registration.account_type
      )
    ) {
      await clearRegistrationDraft();
      return null;
    }

    if (
      draft.email !== normalizeEmail(authenticatedEmail)
    ) {
      return null;
    }

    return draft.registration;
  } catch {
    await clearRegistrationDraft();
    return null;
  }
}

export async function clearRegistrationDraft():
  Promise<void> {
  await platformStorage.removeItem(STORAGE_KEY);
}
