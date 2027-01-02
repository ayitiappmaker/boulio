import { supabase } from '@/lib/supabase';
import type { OrderAction, StoreOrderStatus } from './storeOrderManagementModel';

export type StoreOrderSummary = {
  id: string; order_reference: string; customer_name: string; fulfillment_method: 'pickup' | 'delivery';
  subtotal_cents: number; currency: string; status: StoreOrderStatus; created_at: string;
};
export type StoreOrderDetail = StoreOrderSummary & {
  customer_phone: string; customer_email: string | null; delivery_address: string | null; customer_notes: string | null;
  confirmed_at: string | null; ready_at: string | null; completed_at: string | null; cancelled_at: string | null;
  cancellation_reason: string | null;
  items: { product_name: string; unit_price_cents: number; quantity: number; line_total_cents: number }[];
  history: { actor_user_id: string; previous_status: StoreOrderStatus; new_status: StoreOrderStatus; created_at: string }[];
};
function client() { if (!supabase) throw new Error('STORE_UNAVAILABLE'); return supabase; }
export async function listStoreOrders(accountId: string, status: StoreOrderStatus | null, search: string, offset: number): Promise<StoreOrderSummary[]> {
  const { data, error } = await client().rpc('commercial_list_store_orders', { p_account_id: accountId, p_status: status, p_search: search, p_limit: 40, p_offset: offset });
  if (error) throw error;
  return data ?? [];
}
export async function getStoreOrder(accountId: string, orderId: string): Promise<StoreOrderDetail> {
  const { data, error } = await client().rpc('commercial_get_store_order', { p_account_id: accountId, p_order_id: orderId });
  if (error) throw error;
  return data as StoreOrderDetail;
}
export async function transitionStoreOrder(accountId: string, orderId: string, action: OrderAction, reason?: string): Promise<void> {
  const { error } = await client().rpc('commercial_transition_store_order', { p_account_id: accountId, p_order_id: orderId, p_new_status: action, p_cancellation_reason: reason ?? null });
  if (error) throw error;
}
