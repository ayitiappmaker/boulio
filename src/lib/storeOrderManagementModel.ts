export type StoreOrderStatus = 'pending' | 'confirmed' | 'ready' | 'completed' | 'cancelled';
export type OrderAction = 'confirmed' | 'ready' | 'completed' | 'cancelled';
export const orderStatuses: StoreOrderStatus[] = ['pending','confirmed','ready','completed','cancelled'];
export function allowedOrderActions(status: StoreOrderStatus): OrderAction[] {
  switch (status) {
    case 'pending': return ['confirmed','cancelled'];
    case 'confirmed': return ['ready','cancelled'];
    case 'ready': return ['completed','cancelled'];
    default: return [];
  }
}
export function validCancellationReason(reason: string): boolean {
  return reason.trim().length >= 1 && reason.trim().length <= 500;
}
export function orderErrorMessage(message: string): string {
  if (message.includes('INVALID_ORDER_TRANSITION')) return 'This order changed. Refresh it before taking another action.';
  if (message.includes('CANCELLATION_REASON_REQUIRED')) return 'Enter a cancellation reason.';
  if (message.includes('STORE_ORDER_NOT_FOUND')) return 'This order is unavailable.';
  return 'The order could not be updated. Please refresh and try again.';
}
export function orderErrorCode(message: string): 'transitionError' | 'reasonError' | 'notFoundError' | 'genericError' {
  if (message.includes('INVALID_ORDER_TRANSITION')) return 'transitionError';
  if (message.includes('CANCELLATION_REASON_REQUIRED')) return 'reasonError';
  if (message.includes('STORE_ORDER_NOT_FOUND')) return 'notFoundError';
  return 'genericError';
}
export function formatOrderDate(value: string, locale: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(locale);
}

export function orderDetailData(detail: {
  customer_name: string; customer_phone: string; customer_email: string | null;
  delivery_address: string | null; customer_notes: string | null;
  items: { product_name: string; unit_price_cents: number; quantity: number; line_total_cents: number }[];
  history: { actor_user_id: string; previous_status: StoreOrderStatus; new_status: StoreOrderStatus; created_at: string }[];
}) {
  return {
    contacts: [
      { field: 'customer' as const, value: detail.customer_name },
      { field: 'phone' as const, value: detail.customer_phone },
      { field: 'email' as const, value: detail.customer_email },
      { field: 'address' as const, value: detail.delivery_address },
      { field: 'notes' as const, value: detail.customer_notes },
    ].filter(row => !!row.value),
    items: detail.items,
    history: detail.history,
  };
}
