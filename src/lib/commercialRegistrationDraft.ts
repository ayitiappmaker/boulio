import { platformStorage } from '@/lib/storage';
import type { CommercialRegistration } from '@/lib/commercial';

const STORAGE_KEY = 'boulio.commercial.registration.v1';

export type RegistrationDraftState =
  | 'in_progress' | 'definite_failure' | 'uncertain' | 'awaiting_verification' | 'legacy';

type RegistrationDraft = {
  email: string;
  registration: CommercialRegistration;
  createdAt: number;
  state?: Exclude<RegistrationDraftState, 'legacy'>;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function draftKey(email: string): string {
  return `${STORAGE_KEY}:${encodeURIComponent(normalizeEmail(email))}`;
}

export async function saveRegistrationDraft(
  email: string,
  registration: CommercialRegistration,
  state: Exclude<RegistrationDraftState, 'legacy'> = 'in_progress'
): Promise<void> {
  const draft: RegistrationDraft = {
    email: normalizeEmail(email),
    registration,
    createdAt: Date.now(),
    state,
  };

  await platformStorage.setItem(
    draftKey(email),
    JSON.stringify(draft)
  );
}

export async function getRegistrationDraft(
  authenticatedEmail: string
): Promise<CommercialRegistration | null> {
  return (await getRegistrationDraftRecord(authenticatedEmail))?.registration ?? null;
}

export async function getRegistrationDraftRecord(authenticatedEmail: string): Promise<{
  registration: CommercialRegistration;
  state: RegistrationDraftState;
} | null> {
  const raw = await platformStorage.getItem(draftKey(authenticatedEmail))
    ?? await platformStorage.getItem(STORAGE_KEY);

  if (!raw) return null;

  try {
    const draft = JSON.parse(raw) as RegistrationDraft;

    if (
      !draft.registration?.request_id ||
      !['retailer', 'operator'].includes(
        draft.registration.account_type
      )
    ) {
      return null;
    }

    if (
      draft.email !== normalizeEmail(authenticatedEmail)
    ) {
      return null;
    }

    const state = draft.state && ['in_progress', 'definite_failure', 'uncertain', 'awaiting_verification'].includes(draft.state)
      ? draft.state : 'legacy';
    return { registration: draft.registration, state };
  } catch {
    return null;
  }
}

export async function clearRegistrationDraft(email: string):
  Promise<void> {
  await platformStorage.removeItem(draftKey(email));
  const legacy = await platformStorage.getItem(STORAGE_KEY);
  if (legacy) {
    try {
      if (JSON.parse(legacy).email === normalizeEmail(email)) await platformStorage.removeItem(STORAGE_KEY);
    } catch { /* Keep an unreadable legacy draft untouched. */ }
  }
}
