import { supabase } from '@/lib/supabase';

export const reservedStoreSlugs = new Set(['app','api','www','admin','auth','business','store','stores','mail','email','smtp','ftp','cdn','static','assets','images','status','support','help','docs','blog','dev','staging','sandbox','test','beta','preview','payments','checkout','webhooks','boulio']);
export const normalizeStoreSlug = (value: string) => value.trim().toLowerCase();
export function validStoreSlug(value: string) {
  return /^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])?$/.test(value) && !reservedStoreSlugs.has(value);
}
export type Store = { slug: string; display_name: string; description: string; logo_url: string | null; is_active: boolean };
export type PublicStore = Omit<Store, 'is_active'>;
export function storeSlugFromHostname(hostname: string): string | null {
  const match = /^([a-z0-9-]+)\.boulio\.app$/i.exec(hostname.toLowerCase());
  return match && validStoreSlug(match[1]) ? match[1] : null;
}
export async function getStore(accountId: string): Promise<Store | null> {
  if (!supabase) throw new Error('STORE_UNAVAILABLE');
  const { data, error } = await supabase.rpc('commercial_get_store', { p_account_id: accountId });
  if (error) throw error;
  return data?.[0] ?? null;
}
export async function saveStore(accountId: string, store: Store) {
  if (!supabase || !validStoreSlug(store.slug)) throw new Error('INVALID_STORE_SLUG');
  const { error } = await supabase.rpc('commercial_save_store', {
    p_account_id: accountId, p_slug: store.slug, p_display_name: store.display_name,
    p_description: store.description, p_logo_url: store.logo_url, p_is_active: store.is_active,
  });
  if (error) throw error;
}
export async function getPublicStore(slug: string): Promise<PublicStore | null> {
  if (!supabase || !validStoreSlug(slug)) return null;
  const { data, error } = await supabase.rpc('commercial_public_store', { p_slug: slug });
  if (error) throw error;
  return data?.[0] ?? null;
}
