import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';

export type CommercialReceipt = {
  transaction_id: string;
  transaction_reference: number;
  business_name: string;
  completed_at: string;
  product_name: string;
  recipient_benefits?: unknown[] | null;
  carrier: string;
  recipient_phone: string;
  selling_cents: number;
  currency: string;
  selling_amount: number;
  exchange_rate: number | null;
  status: 'completed';
};

export async function getCommercialReceipt(
  accountId: string,
  transactionId: string,
): Promise<CommercialReceipt> {
  if (!supabase || !await getCurrentSession()) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  const { data, error } = await supabase.rpc(
    'commercial_get_receipt',
    {
      p_account_id: accountId,
      p_transaction_id: transactionId,
    },
  );

  if (
    error ||
    !data ||
    data.transaction_id !== transactionId ||
    !Number.isSafeInteger(data.transaction_reference) ||
    !/^\d{12}$/.test(String(data.transaction_reference)) ||
    data.status !== 'completed' ||
    !Number.isFinite(data.selling_amount) ||
    data.selling_amount < 0 ||
    !/^[A-Z]{3}$/.test(data.currency)
  ) {
    throw new Error('COMMERCIAL_RECEIPT_UNAVAILABLE');
  }

  return data as CommercialReceipt;
}


export function getCommercialReceiptProductLabel(
  receipt: Pick<CommercialReceipt, 'product_name' | 'recipient_benefits'>,
  locale?: string,
): string {
  if (!Array.isArray(receipt.recipient_benefits)) {
    return receipt.product_name;
  }

  if (receipt.recipient_benefits.length !== 1) {
    return receipt.product_name;
  }

  const benefit = receipt.recipient_benefits[0];

  if (!benefit || typeof benefit !== 'object') {
    return receipt.product_name;
  }

  const record = benefit as Record<string, unknown>;

  if (
    record.type !== 'CREDITS' ||
    record.unit !== 'HTG' ||
    record.unit_type !== 'CURRENCY' ||
    !record.amount ||
    typeof record.amount !== 'object'
  ) {
    return receipt.product_name;
  }

  const amount = (
    record.amount as Record<string, unknown>
  ).total_including_tax;

  if (
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    return receipt.product_name;
  }

  return `${amount.toLocaleString(locale)} HTG`;
}
