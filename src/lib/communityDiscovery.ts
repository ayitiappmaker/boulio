export type CommunityCategory = 'all' | 'food' | 'barbers' | 'beauty' | 'automotive' | 'professional' | 'other';

export type CommunityProfile = {
  id: string;
  name: string;
  category: Exclude<CommunityCategory, 'all'>;
  subcategory: string;
  description: string;
  city: string;
  state: string;
  photoUri?: string;
  publicationStatus: 'demo' | 'published';
};

export const COMMUNITY_DEMO_ENABLED = typeof __DEV__ !== 'undefined' && __DEV__;

export const communityCategories: CommunityCategory[] = [
  'all', 'food', 'barbers', 'beauty', 'automotive', 'professional', 'other',
];

export const communityCategoryIcons = {
  all: { ios: 'square.grid.2x2', android: 'apps', web: 'apps' },
  food: { ios: 'fork.knife', android: 'restaurant', web: 'restaurant' },
  barbers: { ios: 'scissors', android: 'content_cut', web: 'content_cut' },
  beauty: { ios: 'sparkles', android: 'spa', web: 'spa' },
  automotive: { ios: 'car.side', android: 'directions_car', web: 'directions_car' },
  professional: { ios: 'briefcase', android: 'work', web: 'work' },
  other: { ios: 'wrench.adjustable', android: 'handyman', web: 'handyman' },
} as const satisfies Record<CommunityCategory, { ios: string; android: string; web: string }>;

// Development-only examples. Never expose these as published sellers.
const developmentProfiles: CommunityProfile[] = [
  { id: 'demo-ramsha', name: 'Ramsha Corp', category: 'professional', subcategory: 'Tax & accounting',
    description: 'Tax preparation and accounting services.', city: 'Evansville', state: 'IN', publicationStatus: 'demo' },
  { id: 'demo-barber', name: 'Independent barber', category: 'barbers', subcategory: 'Haircuts',
    description: 'Haircuts and beard care.', city: 'Evansville', state: 'IN', publicationStatus: 'demo' },
  { id: 'demo-cook', name: 'Home cook', category: 'food', subcategory: 'Home cooking',
    description: 'Home-style meals for local pickup.', city: 'Evansville', state: 'IN', publicationStatus: 'demo' },
  { id: 'demo-mechanic', name: 'Independent mechanic', category: 'automotive', subcategory: 'Auto repair',
    description: 'Routine car maintenance and repairs.', city: 'Evansville', state: 'IN', publicationStatus: 'demo' },
  { id: 'demo-braider', name: 'Hair braider', category: 'beauty', subcategory: 'Braiding',
    description: 'Hair braiding by appointment.', city: 'Evansville', state: 'IN', publicationStatus: 'demo' },
];

export function getCommunityProfiles(isDevelopment = COMMUNITY_DEMO_ENABLED): CommunityProfile[] {
  return isDevelopment ? developmentProfiles : [];
}

export function getPublishedFeaturedProfiles(profiles: CommunityProfile[]): CommunityProfile[] {
  return profiles.filter((profile) => profile.publicationStatus === 'published').slice(0, 3);
}

export function filterCommunityProfiles(
  profiles: CommunityProfile[],
  { category = 'all', city = 'all', search = '' }: { category?: CommunityCategory; city?: string; search?: string }
): CommunityProfile[] {
  const query = search.trim().toLocaleLowerCase();
  return profiles.filter((profile) =>
    (category === 'all' || profile.category === category) &&
    (city === 'all' || profile.city === city) &&
    (!query || [profile.name, profile.subcategory, profile.description, profile.city, profile.state]
      .some((value) => value.toLocaleLowerCase().includes(query)))
  );
}
