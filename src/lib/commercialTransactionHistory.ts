import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';
import {
  parseTransactionHistoryPage,
  TRANSACTION_HISTORY_PAGE_SIZE,
  type TransactionHistoryCursor,
} from './commercialTransactionHistoryPage';

export async function getCommercialTransactionHistory(
  accountId: string,
  before: TransactionHistoryCursor | null = null,
) {
  if (!supabase || !await getCurrentSession()) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  const { data, error } = await supabase.rpc('commercial_transaction_history', {
    p_account_id: accountId,
    p_page_size: TRANSACTION_HISTORY_PAGE_SIZE,
    p_before_created_at: before?.createdAt ?? null,
    p_before_id: before?.id ?? null,
  });

  if (error) throw new Error('TRANSACTION_HISTORY_UNAVAILABLE');
  return parseTransactionHistoryPage(data);
}
