import assert from 'node:assert/strict';
import test from 'node:test';

import { communityCopy, localizeCommunityProfile } from '../src/lib/communityCopy.ts';
import { communityCategories, communityCategoryIcons, filterCommunityProfiles, getCommunityProfiles, getPublishedFeaturedProfiles } from '../src/lib/communityDiscovery.ts';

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
  assert.deepEqual(filterCommunityProfiles(profiles, { category: 'food' }).map((profile) => profile.id), ['demo-cook']);
  assert.deepEqual(filterCommunityProfiles(profiles, { city: 'Evansville', search: 'tax' }).map((profile) => profile.id), ['demo-ramsha']);
  assert.deepEqual(filterCommunityProfiles(profiles, { category: 'beauty', city: 'Houston' }), []);
  assert.deepEqual(filterCommunityProfiles(profiles, { search: 'no matching service' }), []);
  assert.equal(profiles.length, 5);
});

test('all five languages provide localized interface and fixture details', () => {
  for (const language of ['ht', 'en', 'fr', 'es', 'pt']) {
    const copy = communityCopy[language];
    assert.ok(copy.heading && copy.emptyTitle && copy.search && copy.demoNotice);
    assert.deepEqual(Object.keys(copy.categories), communityCategories);
    assert.ok(profiles.every((profile) => localizeCommunityProfile(profile, language).description));
  }
  assert.equal(communityCopy.ht.heading, 'Kominote');
  assert.equal(communityCopy.en.heading, 'Community');
});
