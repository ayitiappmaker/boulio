import { supabase } from '@/lib/supabase';

import type { CartLine } from './storeCartModel';
import type { CheckoutInput, OrderConfirmation } from './storeCheckoutModel';
export { validateCheckoutForm, checkoutSignature } from './storeCheckoutModel';
export type { CheckoutForm, CheckoutInput, OrderConfirmation } from './storeCheckoutModel';
export async function submitStoreOrder(slug: string, lines: CartLine[], input: CheckoutInput, idempotencyKey: string): Promise<OrderConfirmation> {
  if (!supabase) throw new Error('STORE_UNAVAILABLE');
  const { data, error } = await supabase.rpc('commercial_create_store_order', {
    p_store_slug: slug,
    p_items: lines.map(line => ({ product_id: line.id, quantity: line.quantity, expected_price_cents: line.price_cents })),
    p_customer_name: input.name, p_customer_phone: input.phone, p_customer_email: input.email,
    p_fulfillment_method: input.method, p_delivery_address: input.address, p_customer_notes: input.notes,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error(error.message);
  return data as OrderConfirmation;
}
