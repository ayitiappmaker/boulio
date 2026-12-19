import { supabase } from './supabase';
import { communityCategories, communitySubcategories, type CommunityProfile } from './communityDiscovery';

const columns = 'id,professional_name,business_name,photo_url,category,subcategory,city,state,service_description,service_area,about,services,languages_spoken,phone_number,whatsapp_number,website_url,share_url,publication_status';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CommunityReadClient = {
  from(table: string): any;
};

export function mapCommunityProfile(row: any): CommunityProfile | null {
  if (!row || row.publication_status !== 'published' || !uuid.test(row.id ?? '') ||
    !communityCategories.includes(row.category) || row.category === 'all' ||
    !communitySubcategories[row.category as keyof typeof communitySubcategories].includes(row.subcategory) ||
    !row.professional_name?.trim() || !row.service_description?.trim() || !row.city?.trim() ||
    !/^[A-Z]{2}$/.test(row.state ?? '')) return null;
  return {
    id: row.id, name: row.professional_name, businessName: row.business_name || undefined,
    category: row.category, subcategoryKey: row.subcategory, subcategory: row.subcategory,
    description: row.service_description, city: row.city, state: row.state,
    photoUri: row.photo_url || undefined, serviceArea: row.service_area || undefined,
    about: row.about || undefined,
    services: Array.isArray(row.services) ? row.services.filter((item: any) => typeof item?.name === 'string') : [],
    languagesSpoken: Array.isArray(row.languages_spoken) ? row.languages_spoken.filter((item: string) =>
      ['ht', 'en', 'fr', 'es', 'pt'].includes(item)) : [],
    phone: row.phone_number || undefined, whatsapp: row.whatsapp_number || undefined,
    website: row.website_url || undefined, shareUrl: row.share_url || undefined,
    publicationStatus: 'published',
  };
}

export async function listPublishedCommunityProfiles(client: CommunityReadClient | null = supabase): Promise<CommunityProfile[]> {
  if (!client) throw new Error('community_unavailable');
  const { data, error } = await client.from('community_profiles').select(columns)
    .eq('publication_status', 'published').order('professional_name').limit(200);
  if (error) throw new Error('community_unavailable');
  return (data ?? []).map(mapCommunityProfile).filter((profile: CommunityProfile | null): profile is CommunityProfile => !!profile);
}

export async function getPublishedCommunityProfile(id: string, client: CommunityReadClient | null = supabase): Promise<CommunityProfile | null> {
  if (!uuid.test(id) || !client) return null;
  const { data, error } = await client.from('community_profiles').select(columns)
    .eq('id', id).eq('publication_status', 'published').maybeSingle();
  if (error) throw new Error('community_unavailable');
  return mapCommunityProfile(data);
}
