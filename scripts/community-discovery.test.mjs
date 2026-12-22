import assert from 'node:assert/strict';
import test from 'node:test';

import { communityCopy, localizeCommunityProfile } from '../src/lib/communityCopy.ts';
import { changeCommunityCategory, communityCategories, communityCategoryIcons, communitySubcategories,
  filterCommunityProfiles, getCommunityProfileActions, getCommunityProfileById,
  getCommunityProfiles, getPublishedFeaturedProfiles } from '../src/lib/communityDiscovery.ts';

const profiles = getCommunityProfiles(true);

test('development fixtures stay out of production and cannot appear as published featured sellers', () => {
  assert.equal(getCommunityProfiles(false).length, 0);
  assert.equal(profiles.length, 5);
  assert.ok(profiles.every((profile) => profile.publicationStatus === 'demo' && !profile.photoUri));
  assert.ok(profiles.every((profile) => profile.city === 'Evansville' && profile.state === 'IN'));
  assert.deepEqual(getPublishedFeaturedProfiles(profiles), []);
});

test('category, city and search filters combine immediately without changing the source list', () => {
  assert.deepEqual(communityCategories, ['all', 'food', 'barbers', 'beauty', 'automotive', 'professional', 'other']);
  assert.deepEqual(Object.keys(communityCategoryIcons), communityCategories);
  assert.ok(communityCategories.every((item) => communityCategoryIcons[item].ios && communityCategoryIcons[item].android));
  assert.ok(communitySubcategories.food.includes('restaurants'));
  assert.ok(communitySubcategories.food.includes('home_cooks'));
  assert.ok(communitySubcategories.food.includes('catering'));
  assert.ok(communitySubcategories.food.includes('bakeries'));
  assert.ok(communitySubcategories.professional.includes('tax_services'));
  assert.deepEqual(filterCommunityProfiles(profiles, { category: 'food' }).map((profile) => profile.id), ['demo-cook']);
  assert.deepEqual(filterCommunityProfiles(profiles, { category: 'food', subcategory: 'home_cooks' }).map((profile) => profile.id), ['demo-cook']);
  assert.deepEqual(filterCommunityProfiles(profiles, { category: 'food', subcategory: 'restaurants' }), []);
  assert.deepEqual(filterCommunityProfiles(profiles, { category: 'professional', subcategory: 'tax_accounting' }).map((profile) => profile.id), ['demo-ramsha']);
  assert.deepEqual(filterCommunityProfiles(profiles, { category: 'all', subcategory: 'home_cooks' }), []);
  assert.deepEqual(filterCommunityProfiles(profiles, { city: 'Evansville', search: 'tax' }).map((profile) => profile.id), ['demo-ramsha']);
  assert.deepEqual(filterCommunityProfiles(profiles, { category: 'beauty', city: 'Houston' }), []);
  assert.deepEqual(filterCommunityProfiles(profiles, { search: 'no matching service' }), []);
  assert.equal(profiles.length, 5);
});

test('changing or resetting category clears an incompatible subcategory', () => {
  assert.deepEqual(changeCommunityCategory('beauty'), { category: 'beauty', subcategory: 'all' });
  assert.deepEqual(changeCommunityCategory('all'), { category: 'all', subcategory: 'all' });
  assert.equal(filterCommunityProfiles(profiles, changeCommunityCategory('all')).length, profiles.length);
});

test('all five languages provide localized interface and fixture details', () => {
  for (const language of ['ht', 'en', 'fr', 'es', 'pt']) {
    const copy = communityCopy[language];
    assert.ok(copy.heading && copy.emptyTitle && copy.search && copy.demoNotice);
    assert.ok(copy.filters && copy.categoryLabel && copy.subcategoryLabel && copy.reset && copy.showResults);
    assert.deepEqual(Object.keys(copy.categories), communityCategories);
    assert.ok(Object.values(communitySubcategories).flat().every((item) => copy.subcategories[item]));
    assert.ok(profiles.every((profile) => localizeCommunityProfile(profile, language).description));
    assert.ok(copy.profile.back && copy.profile.about && copy.profile.services && copy.profile.missingTitle);
    assert.ok(profiles.every((profile) => localizeCommunityProfile(profile, language).services?.length));
  }
  assert.equal(communityCopy.ht.heading, 'Kominote');
  assert.equal(communityCopy.en.heading, 'Community');
});

test('profile lookup rejects missing, malformed and production-disabled identifiers', () => {
  assert.equal(getCommunityProfileById('demo-ramsha', true)?.name, 'Ramsha Corp');
  assert.equal(getCommunityProfileById('demo-ramsha', false), null);
  for (const id of [undefined, ['demo-ramsha'], '', 'demo-missing', '../demo-ramsha']) {
    assert.equal(getCommunityProfileById(id, true), null);
  }
});

test('demo profiles never expose contact or public sharing actions', () => {
  for (const profile of profiles) {
    assert.deepEqual(getCommunityProfileActions(profile), { call: null, whatsapp: null, website: null, share: null });
    assert.equal(profile.photoUri, undefined);
    assert.equal(profile.website, undefined);
  }
  const published = { ...profiles[0], id: '200dd9d9-438e-4aa9-be62-ee47b856a4b9', publicationStatus: 'published', phone: '+1 812 555 0100',
    whatsapp: '18125550100', website: 'https://example.com', shareUrl: 'https://example.com/profile' };
  assert.deepEqual(getCommunityProfileActions(published), {
    call: 'tel:+18125550100', whatsapp: 'https://wa.me/18125550100',
    website: 'https://example.com', share: 'https://boulio.app/community/200dd9d9-438e-4aa9-be62-ee47b856a4b9',
  });
  assert.equal(getCommunityProfileActions({ ...published, shareUrl: 'javascript:alert(1)' }).share, 'https://boulio.app/community/200dd9d9-438e-4aa9-be62-ee47b856a4b9');
  assert.equal(getCommunityProfileActions({ ...published, shareUrl: undefined }).share, 'https://boulio.app/community/200dd9d9-438e-4aa9-be62-ee47b856a4b9');
  assert.equal(getCommunityProfileActions({ ...published, id: '../invalid' }).share, null);
  assert.equal(getCommunityProfileActions({ ...published, publicationStatus: 'draft' }).share, null);
  assert.equal(getCommunityProfileActions({ ...published, publicationStatus: 'archived' }).share, null);
});
