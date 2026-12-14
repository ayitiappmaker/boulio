import type { TopUpOrderRecord } from '@/lib/topupOrders';

/** An order can hold an unresolved Stripe intent even when paymentStatus is unpaid. */
export function canRestartAirtimeDraft(input: {
  order: TopUpOrderRecord | null;
  storedOrderId: string | null;
  paymentInFlight: boolean;
  submitting: boolean;
}) {
  return !input.order && !input.storedOrderId && !input.paymentInFlight && !input.submitting;
}
