import type { PublicStoreProduct } from './commercialStoreProducts';

export type CartLine = PublicStoreProduct & { quantity: number };
export type CartState = { slug: string; lines: CartLine[] };
export const cartKey = (slug: string) => `boulio:store-cart:${slug}`;
export const attemptKey = (slug: string) => `boulio:store-checkout-attempt:${slug}`;
export const cartCount = (lines: CartLine[]) => lines.reduce((sum, line) => sum + line.quantity, 0);
export const cartSubtotal = (lines: CartLine[]) => lines.reduce((sum, line) => sum + line.price_cents * line.quantity, 0);

export function addCartProduct(lines: CartLine[], product: PublicStoreProduct): CartLine[] {
  const existing = lines.find(line => line.id === product.id);
  if (existing) return changeCartQuantity(lines, product.id, existing.quantity + 1);
  if (lines.length >= 30 || cartCount(lines) >= 200) return lines;
  return [...lines, { ...product, quantity: 1 }];
}
export function changeCartQuantity(lines: CartLine[], productId: string, quantity: number): CartLine[] {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 20) return lines;
  const previous = lines.find(line => line.id === productId);
  if (!previous || cartCount(lines) - previous.quantity + quantity > 200) return lines;
  return lines.flatMap(line => line.id === productId ? (quantity === 0 ? [] : [{ ...line, quantity }]) : [line]);
}
export function parseStoredCart(raw: string | null, slug: string): CartLine[] {
  if (!raw || !/^[a-z0-9-]{1,63}$/.test(slug)) return [];
  try {
    const state: CartState = JSON.parse(raw);
    if (state.slug !== slug || !Array.isArray(state.lines) || state.lines.length > 30) return [];
    const ids = new Set<string>();
    const lines = state.lines.filter(line => {
      if (!line || typeof line.id !== 'string' || ids.has(line.id) || typeof line.name !== 'string' ||
          !Number.isInteger(line.price_cents) || line.price_cents < 1 || !Number.isInteger(line.quantity) ||
          line.quantity < 1 || line.quantity > 20 || typeof line.currency !== 'string') return false;
      ids.add(line.id); return true;
    });
    return cartCount(lines) <= 200 ? lines : [];
  } catch { return []; }
}

export function matchingCheckoutAttempt(raw: string | null, signature: string): string | null {
  if (!raw) return null;
  try {
    const attempt = JSON.parse(raw);
    return attempt?.signature === signature && typeof attempt.key === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(attempt.key) ? attempt.key : null;
  } catch { return null; }
}
