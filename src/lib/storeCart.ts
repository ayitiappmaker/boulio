import { platformStorage } from '@/lib/storage';
import { validStoreSlug } from '@/lib/commercialStore';

import { cartKey, attemptKey, parseStoredCart, matchingCheckoutAttempt, type CartLine } from './storeCartModel';
export { cartKey, attemptKey, cartCount, cartSubtotal, addCartProduct, changeCartQuantity, parseStoredCart } from './storeCartModel';
export type { CartLine, CartState } from './storeCartModel';
export async function loadStoreCart(slug: string): Promise<CartLine[]> {
  if (!validStoreSlug(slug)) return [];
  return parseStoredCart(await platformStorage.getItem(cartKey(slug)), slug);
}
export async function saveStoreCart(slug: string, lines: CartLine[]): Promise<void> {
  if (validStoreSlug(slug)) await platformStorage.setItem(cartKey(slug), JSON.stringify({ slug, lines }));
}
export async function clearStoreCart(slug: string): Promise<void> {
  if (validStoreSlug(slug)) await platformStorage.removeItem(cartKey(slug));
}
export async function getCheckoutAttemptKey(slug: string, signature: string): Promise<string> {
  const key = attemptKey(slug);
  const existing = matchingCheckoutAttempt(await platformStorage.getItem(key), signature);
  if (existing) return existing;
  const id = globalThis.crypto.randomUUID();
  await platformStorage.setItem(key, JSON.stringify({ signature, key: id }));
  return id;
}
export async function clearCheckoutAttempt(slug: string): Promise<void> {
  if (validStoreSlug(slug)) await platformStorage.removeItem(attemptKey(slug));
}
