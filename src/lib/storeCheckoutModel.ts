import type { CartLine } from './storeCartModel';

export type CheckoutForm = { name: string; phone: string; email: string; method: 'pickup' | 'delivery'; address: string; notes: string };
export type CheckoutInput = { name: string; phone: string; email: string | null; method: 'pickup' | 'delivery'; address: string | null; notes: string | null };
export type OrderConfirmation = {
  order_reference: string; store_name: string; subtotal_cents: number; currency: string;
  fulfillment_method: 'pickup' | 'delivery'; status: 'pending';
  items: { name: string; unit_price_cents: number; quantity: number; line_total_cents: number }[];
};
export function validateCheckoutForm(form: CheckoutForm, lines: CartLine[]): CheckoutInput | null {
  const name = form.name.trim(); const phone = form.phone.trim(); const email = form.email.trim().toLowerCase();
  const address = form.address.trim(); const notes = form.notes.trim();
  if (lines.length < 1 || lines.length > 30 || !name || name.length > 120 || !/^[+0-9][0-9 ()-]{6,29}$/.test(phone) ||
      (email !== '' && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) ||
      (form.method !== 'pickup' && form.method !== 'delivery') ||
      (form.method === 'delivery' && (!address || address.length > 500)) || notes.length > 1000) return null;
  return { name, phone, email: email || null, method: form.method, address: form.method === 'delivery' ? address : null, notes: notes || null };
}
export function checkoutSignature(input: CheckoutInput, lines: CartLine[]): string {
  return JSON.stringify({ input, items: lines.map(line => [line.id, line.quantity, line.price_cents]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))) });
}
