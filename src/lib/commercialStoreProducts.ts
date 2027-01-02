import { supabase } from '@/lib/supabase';
import { validStoreSlug } from '@/lib/commercialStore';

export type StoreProduct = {
  id: string;
  name: string;
  description: string;
  category: string;
  price_cents: number;
  currency: string;
  image_url: string | null;
  stock_quantity: number;
  is_active: boolean;
};
export type PublicStoreProduct = Pick<StoreProduct, 'id' | 'name' | 'description' | 'category' | 'price_cents' | 'currency' | 'image_url'>;
export type ProductInput = Pick<StoreProduct, 'name' | 'description' | 'category' | 'price_cents' | 'image_url' | 'stock_quantity'>;

function client() {
  if (!supabase) throw new Error('STORE_UNAVAILABLE');
  return supabase;
}
export async function listOwnerStoreProducts(accountId: string, search = '', offset = 0): Promise<StoreProduct[]> {
  const { data, error } = await client().rpc('commercial_list_store_products', { p_account_id: accountId, p_search: search, p_limit: 40, p_offset: offset });
  if (error) throw error;
  return data ?? [];
}
export async function createStoreProduct(accountId: string, input: ProductInput): Promise<string> {
  const { data, error } = await client().rpc('commercial_create_store_product', {
    p_account_id: accountId, p_name: input.name, p_description: input.description, p_category: input.category,
    p_price_cents: input.price_cents, p_image_url: input.image_url, p_stock_quantity: input.stock_quantity, p_is_active: false,
  });
  if (error) throw error;
  return data;
}
export async function updateStoreProduct(accountId: string, productId: string, input: ProductInput): Promise<void> {
  const { error } = await client().rpc('commercial_update_store_product', {
    p_account_id: accountId, p_product_id: productId, p_name: input.name, p_description: input.description,
    p_category: input.category, p_price_cents: input.price_cents, p_image_url: input.image_url, p_stock_quantity: input.stock_quantity,
  });
  if (error) throw error;
}
export async function setStoreProductActive(accountId: string, productId: string, active: boolean): Promise<void> {
  const { error } = await client().rpc('commercial_set_store_product_active', { p_account_id: accountId, p_product_id: productId, p_is_active: active });
  if (error) throw error;
}
export async function listPublicStoreProducts(slug: string, offset = 0): Promise<PublicStoreProduct[]> {
  if (!validStoreSlug(slug)) return [];
  const { data, error } = await client().rpc('commercial_public_store_products', { p_slug: slug, p_limit: 40, p_offset: offset });
  if (error) throw error;
  return data ?? [];
}
