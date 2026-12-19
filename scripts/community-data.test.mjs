import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { filterCommunityProfiles, getCommunityProfileActions } from '../src/lib/communityDiscovery.ts';

const source = readFileSync(new URL('../src/lib/communityData.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const module = { exports: {} };
vm.runInNewContext(compiled, { module, exports: module.exports, require(path) {
  if (path === './supabase') return { supabase: null };
  if (path === './communityDiscovery') return {
    communityCategories: ['all','food','barbers','beauty','automotive','professional','other'],
    communitySubcategories: { food: ['home_cooks'], barbers: ['haircuts'], beauty: ['braiding'],
      automotive: ['auto_repair'], professional: ['tax_accounting', 'tax_services'], other: ['cleaning'] },
  };
  throw new Error(path);
} });
const { mapCommunityProfile, listPublishedCommunityProfiles, getPublishedCommunityProfile } = module.exports;
const id = '11111111-1111-4111-8111-111111111111';
const row = { id, professional_name: 'Pilot Provider', business_name: null, photo_url: null,
  category: 'food', subcategory: 'home_cooks', city: 'Evansville', state: 'IN',
  service_description: 'Home cooking', publication_status: 'published', services: [], languages_spoken: ['en'] };

function client(data, error = null) {
  const calls = [];
  const query = { select(...args) { calls.push(['select', ...args]); return this; },
    eq(...args) { calls.push(['eq', ...args]); return this; },
    order(...args) { calls.push(['order', ...args]); return this; },
    limit(...args) { calls.push(['limit', ...args]); return Promise.resolve({ data, error }); },
    maybeSingle() { calls.push(['maybeSingle']); return Promise.resolve({ data, error }); } };
  return { calls, from(table) { calls.push(['from', table]); return query; } };
}

test('published discovery preserves city, category and contact data and excludes unpublished rows', async () => {
  const db = client([row, { ...row, publication_status: 'draft' }]);
  const result = await listPublishedCommunityProfiles(db);
  assert.equal(result.length, 1);
  assert.equal(result[0].city, 'Evansville');
  assert.equal(filterCommunityProfiles(result, { category: 'food', subcategory: 'home_cooks', city: 'Evansville' }).length, 1);
  assert.equal(filterCommunityProfiles(result, { category: 'barbers', city: 'Evansville' }).length, 0);
  assert.deepEqual(db.calls.find((call) => call[0] === 'eq'), ['eq', 'publication_status', 'published']);
  assert.equal(mapCommunityProfile({ ...row, category: 'other', subcategory: 'home_cooks' }), null);
});

test('tax-services listing maps professional and business names independently', () => {
  const profile = mapCommunityProfile({ ...row, category: 'professional', subcategory: 'tax_services',
    professional_name: 'Pilot Professional', business_name: 'Pilot Business', photo_url: 'https://example.com/photo.webp' });
  assert.equal(profile?.businessName, 'Pilot Business');
  assert.equal(profile?.name, 'Pilot Professional');
  assert.equal(profile?.subcategoryKey, 'tax_services');
  assert.equal(filterCommunityProfiles([profile], { category: 'professional', subcategory: 'tax_services', city: 'Evansville' }).length, 1);
  assert.deepEqual(getCommunityProfileActions({ ...profile, website: 'https://example.com' }), {
    call: null, whatsapp: null, website: 'https://example.com', share: null,
  });
});

test('published contact destinations are validated before use', () => {
  const profile = { ...mapCommunityProfile(row), phone: '+1 812 555 0100', whatsapp: '18125550100',
    website: 'https://example.com', shareUrl: 'https://example.com/pilot' };
  assert.deepEqual(getCommunityProfileActions(profile), {
    call: 'tel:+18125550100', whatsapp: 'https://wa.me/18125550100',
    website: 'https://example.com', share: 'https://example.com/pilot',
  });
  assert.equal(getCommunityProfileActions({ ...profile, website: 'javascript:alert(1)' }).website, null);
});

test('direct navigation reads only published UUID profiles', async () => {
  const db = client(row);
  assert.equal((await getPublishedCommunityProfile(id, db))?.name, 'Pilot Provider');
  assert.ok(db.calls.some((call) => call[0] === 'eq' && call[1] === 'publication_status'));
  const invalid = client(row);
  assert.equal(await getPublishedCommunityProfile('demo-example', invalid), null);
  assert.equal(invalid.calls.length, 0);
});

test('query failures do not substitute fixtures', async () => {
  await assert.rejects(listPublishedCommunityProfiles(client(null, { message: 'offline' })));
  await assert.rejects(getPublishedCommunityProfile(id, client(null, { message: 'offline' })));
});
