export const TRANSACTION_HISTORY_PAGE_SIZE = 20;

export type CommercialTransactionHistoryRow = {
  transaction_id: string;
  transaction_reference: number;
  created_at: string;
  carrier: 'Digicel' | 'Natcom';
  product_name: string;
  recipient_phone_masked: string;
  selling_cents: number;
  status: 'reserved' | 'processing' | 'completed' | 'failed' | 'unresolved';
};

export type TransactionHistoryCursor = {
  createdAt: string;
  id: string;
};

export function parseTransactionHistoryPage(input: unknown) {
  if (!Array.isArray(input) || input.some(row =>
    !row || typeof row.transaction_id !== 'string' ||
    !Number.isSafeInteger(row.transaction_reference) ||
    !/^\d{12}$/.test(String(row.transaction_reference)) ||
    typeof row.created_at !== 'string' ||
    !['Digicel', 'Natcom'].includes(row.carrier) ||
    typeof row.product_name !== 'string' ||
    typeof row.recipient_phone_masked !== 'string' ||
    !/^\+509\*{6}\d{2}$/.test(row.recipient_phone_masked) ||
    !Number.isSafeInteger(row.selling_cents) || row.selling_cents < 0 ||
    !['reserved', 'processing', 'completed', 'failed', 'unresolved'].includes(row.status)
  )) {
    throw new Error('INVALID_TRANSACTION_HISTORY');
  }

  const items = input.slice(0, TRANSACTION_HISTORY_PAGE_SIZE) as CommercialTransactionHistoryRow[];
  const last = items.at(-1);
  return {
    items,
    nextCursor: input.length > TRANSACTION_HISTORY_PAGE_SIZE && last
      ? { createdAt: last.created_at, id: last.transaction_id }
      : null,
  };
}
