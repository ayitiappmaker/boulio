import { getCurrentSession } from '@/lib/auth';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import type { SavedRecipient } from '@/lib/types';
import type { TopUpCarrier } from '@/lib/types';

export type SavedRecipientRecord = SavedRecipient & {
  userId: string | null;
  createdAt: string;
  updatedAt: string | null;
};

export type CreateSavedRecipientInput = {
  recipientName?: string | null;
  phoneNumber: string;
  carrier: TopUpCarrier;
};

export type CreateSavedRecipientResult = {
  recipient: SavedRecipientRecord;
  created: boolean;
};

type SavedRecipientRow = {
  id: string;
  user_id: string;
  recipient_name: string;
  phone_number: string;
  carrier: TopUpCarrier;
  created_at: string;
  updated_at: string | null;
};

export async function fetchSavedRecipients(): Promise<SavedRecipientRecord[]> {
  const session = await getCurrentSession();
  if (!session?.user?.id) {
    return [];
  }

  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Saved recipients are unavailable because the app service is not configured.');
  }

  const { data, error } = await supabase
    .from('saved_recipients')
    .select('id, user_id, recipient_name, phone_number, carrier, created_at, updated_at')
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).map((row) => mapSavedRecipientRow(row as SavedRecipientRow));
}

export async function createSavedRecipient(
  input: CreateSavedRecipientInput
): Promise<CreateSavedRecipientResult> {
  const session = await getCurrentSession();
  if (!session?.user?.id) {
    throw new Error('Sign in is required before saving a recipient.');
  }

  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Saved recipients are unavailable because the app service is not configured.');
  }

  const recipientName = normalizeRecipientName(input.recipientName, input.phoneNumber);
  const phoneNumber = input.phoneNumber.trim();
  const carrier = input.carrier;
  const normalizedPhone = normalizePhoneNumber(phoneNumber);
  const existingRecipients = await fetchSavedRecipients();
  const existingRecipient = existingRecipients.find(
    (recipient) =>
      recipient.carrier === carrier && normalizePhoneNumber(recipient.phoneNumber) === normalizedPhone
  );

  if (existingRecipient) {
    return { recipient: existingRecipient, created: false };
  }

  const { data, error } = await supabase
    .from('saved_recipients')
    .insert({
      user_id: session.user.id,
      recipient_name: recipientName,
      phone_number: phoneNumber,
      carrier,
    })
    .select('id, user_id, recipient_name, phone_number, carrier, created_at, updated_at')
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return { recipient: mapSavedRecipientRow(data as SavedRecipientRow), created: true };
}

export async function deleteSavedRecipient(recipientId: string): Promise<void> {
  const session = await getCurrentSession();
  if (!session?.user?.id) {
    throw new Error('Sign in is required before deleting a recipient.');
  }

  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Saved recipients are unavailable because the app service is not configured.');
  }

  const { error } = await supabase.from('saved_recipients').delete().eq('id', recipientId);
  if (error) {
    throw new Error(error.message);
  }
}

function mapSavedRecipientRow(row: SavedRecipientRow): SavedRecipientRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.recipient_name,
    carrier: row.carrier,
    phoneNumber: row.phone_number,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizePhoneNumber(value: string) {
  return value.replace(/\D/g, '');
}

function normalizeRecipientName(recipientName: string | null | undefined, phoneNumber: string) {
  const trimmedName = recipientName?.trim();
  if (trimmedName) {
    return trimmedName;
  }

  const digits = normalizePhoneNumber(phoneNumber);
  return digits ? `Recipient ${digits.slice(-4)}` : 'Recipient';
}
