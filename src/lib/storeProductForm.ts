import type { ProductInput } from './commercialStoreProducts';

export type StoreProductForm = { name: string; description: string; category: string; price: string; quantity: string; image: string };

export function parseStoreProductForm(form: StoreProductForm): ProductInput | null {
  const price = form.price.trim();
  const quantity = form.quantity.trim();
  const image = form.image.trim();
  if (!form.name.trim() || form.name.trim().length > 200 || !form.category.trim() || form.category.trim().length > 100 ||
      form.description.trim().length > 2000 || !/^\d+(?:\.\d{1,2})?$/.test(price) || !/^\d+$/.test(quantity) ||
      (image !== '' && (image.length > 2048 || !/^https:\/\/\S+$/.test(image)))) return null;
  const cents = Math.round(Number(price) * 100);
  const stock = Number(quantity);
  if (!Number.isInteger(cents) || cents < 1 || cents > 2147483647 || !Number.isInteger(stock) || stock > 2147483647) return null;
  return { name: form.name.trim(), description: form.description.trim(), category: form.category.trim(), price_cents: cents, stock_quantity: stock, image_url: image || null };
}
