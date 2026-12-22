import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import encode from '../_shared/vendor/jpeg-js/encoder.mjs';

import * as imageValidation from '../_shared/communityImageValidation.mjs';


const env = {SUPABASE_URL: 'http://sandbox.invalid', SUPABASE_SERVICE_ROLE_KEY: 'server-only',
  FULFILLMENT_ADMIN_EMAILS: 'admin@example.test', FULFILLMENT_ADMIN_USER_IDS: ''};
const profiles = new Map();
const consents = new Map();

const galleryImages = new Map();
let gallerySequence = 0;

const galleryRows = profileId =>
  [...galleryImages.values()]
    .filter(row => row.profile_id === profileId)
    .sort((a, b) => a.position - b.position);

const galleryError = message =>
  Response.json(
    {code: 'P0001', message},
    {status: 400}
  );

let enabled = false;
let currentUser = {id: '11111111-1111-4111-8111-111111111111', email: 'admin@example.test'};
const fetchMock = async (raw, init) => {
  const url = new URL(raw);
  if (url.pathname === '/auth/v1/user') return init.headers.Authorization === 'Bearer invalid' ? new Response('{}', {status:401}) : Response.json(currentUser);
  const path = url.pathname.split('/').at(-1);
  const id = url.searchParams.get('id')?.slice(3) ?? url.searchParams.get('profile_id')?.slice(3);
  const body = init.body ? JSON.parse(init.body) : null;
  if (path === 'community_profiles') {
    if (url.searchParams.get('limit') === '0') {
      const count = [...profiles.values()].filter(v => v.publication_status === url.searchParams.get('publication_status')?.slice(3)).length;
      return new Response('[]', {headers: {'content-range': `*/${count}`}});
    }
    if (init.method === 'POST') { const row = {id: '22222222-2222-4222-8222-222222222222', ...body}; profiles.set(row.id, row); return Response.json([row]); }
    if (init.method === 'PATCH') { const row = {...profiles.get(id), ...body}; profiles.set(id, row); return Response.json([row]); }
    return Response.json(id ? [...profiles.values()].filter(v => v.id === id) : [...profiles.values()]);
  }
  if (path === 'community_profile_consents') {
    if (init.method === 'POST') { consents.set(body.profile_id, body); return Response.json([body]); }
    return Response.json(consents.has(id) ? [consents.get(id)] : []);
  }
  if (path === 'community_activation_controls') {
    if (init.method === 'PATCH') { enabled = body.enabled; return Response.json([{enabled}]); }
    return Response.json([{enabled}]);
  }
  if (path === 'community_profile_gallery_images') {
    const profileId = url.searchParams.get('profile_id')?.slice(3);
    const imageId = url.searchParams.get('id')?.slice(3);
    const row = galleryImages.get(imageId);

    return Response.json(
      row && row.profile_id === profileId
        ? [{
            image_data: row.image_data,
            content_type: row.content_type
          }]
        : []
    );
  }

  if (path === 'community_get_admin_gallery') {
    return Response.json(
      galleryRows(body.p_profile_id).map(row => ({
        image_id: row.id,
        position: row.position,
        content_type: row.content_type,
        created_at: row.created_at,
        updated_at: row.updated_at
      }))
    );
  }

  if ([
    'community_add_gallery_image',
    'community_replace_gallery_image',
    'community_remove_gallery_image',
    'community_reorder_gallery_images'
  ].includes(path)) {
    const profileId = body.p_profile_id;
    const profile = profiles.get(profileId);

    if (!profile || profile.publication_status === 'archived') {
      return galleryError('Community profile not found or archived');
    }

    const rows = galleryRows(profileId);

    if (path === 'community_add_gallery_image') {
      if (rows.length >= 5) {
        return galleryError('Gallery image limit reached');
      }

      const position = [1, 2, 3, 4, 5].find(
        value => !rows.some(row => row.position === value)
      );

      const imageId =
        '44444444-4444-4444-8444-' +
        String(++gallerySequence).padStart(12, '0');

      const timestamp = new Date().toISOString();

      galleryImages.set(imageId, {
        id: imageId,
        profile_id: profileId,
        position,
        image_data: body.p_image_data,
        content_type: 'image/jpeg',
        created_at: timestamp,
        updated_at: timestamp
      });

      return Response.json(imageId);
    }

    if (path === 'community_reorder_gallery_images') {
      const ids = body.p_image_ids;

      if (ids.length !== rows.length) {
        return galleryError('Invalid gallery ordering');
      }

      if (
        new Set(ids).size !== ids.length ||
        ids.some(imageId =>
          !rows.some(row => row.id === imageId)
        )
      ) {
        return galleryError('Invalid gallery image identifiers');
      }

      ids.forEach((imageId, index) => {
        galleryImages.get(imageId).position = index + 1;
      });

      return new Response(null, {status: 204});
    }

    const row = galleryImages.get(body.p_image_id);

    if (!row || row.profile_id !== profileId) {
      return galleryError('Gallery image not found');
    }

    if (path === 'community_replace_gallery_image') {
      row.image_data = body.p_image_data;
      row.updated_at = new Date().toISOString();
    }

    if (path === 'community_remove_gallery_image') {
      galleryImages.delete(body.p_image_id);
    }

    return new Response(null, {status: 204});
  }

  throw Error('Unexpected path');
};
const source = fs.readFileSync(new URL('./index.ts', import.meta.url), 'utf8').replace('if ((import.meta as ImportMeta & {main?: boolean}).main) Deno.serve(handle);', '');
const js = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const context = {
  require: name => {
    if (name === '../_shared/communityImageValidation.mjs') {
      return imageValidation;
    }
    throw new Error(`Unexpected import: ${name}`);
  },
  TextDecoder,
  TextEncoder,
  Uint8Array,
  atob,
  btoa,
  exports: {}, Deno: {env: {get: k => env[k]}}, fetch: fetchMock, Response, Request, URL, AbortSignal, console};
vm.runInNewContext(js, context);
const {handle} = context.exports;
const call = async (body, token = 'valid') => {
  const res = await handle(new Request('http://sandbox.invalid', {method: 'POST',
    headers: token ? {Authorization: `Bearer ${token}`} : {}, body: JSON.stringify(body)}));
  return [res.status, await res.json()];
};
const valid = {professional_name: 'Test Seller', category: 'professional', subcategory: 'tax_services',
  city: 'Evansville', state: 'IN', service_description: 'Synthetic listing'};
assert.equal((await call({action:'overview'}, null))[0], 401);
assert.equal((await call({action:'overview'}, 'invalid'))[0], 401);
const noAdmin = {...context, exports: {}, Deno: {env: {get: k => k === 'FULFILLMENT_ADMIN_EMAILS' ? '' : env[k]}}};
vm.runInNewContext(js, noAdmin);
assert.equal((await noAdmin.exports.handle(new Request('http://sandbox.invalid', {method:'POST', headers:{Authorization:'Bearer valid'}, body:'{\"action\":\"overview\"}'}))).status, 503);
currentUser = {id: '33333333-3333-4333-8333-333333333333', email: 'user@example.test'};
assert.equal((await call({action:'list_profiles'}))[0], 403);
currentUser = {id: '11111111-1111-4111-8111-111111111111', email: 'admin@example.test'};
assert.equal((await call({action:'list_profiles'}))[0], 200);
assert.equal((await call({action:'create_profile', profile: {...valid, publication_status:'published'}}))[0], 400);
assert.equal((await call({action:'create_profile', profile: {...valid, subcategory:'home_cooks'}}))[0], 400);
assert.equal((await call({action:'create_profile', profile: {...valid, languages_spoken:['invalid']}}))[0], 400);
assert.equal((await call({action:'create_profile', profile: valid}))[1].profile.publication_status, 'draft');
const id = '22222222-2222-4222-8222-222222222222';
assert.equal((await call({action:'publish_profile', id}))[0], 409);
assert.equal((await call({action:'set_activation', enabled:'true'}))[0], 400);
assert.equal((await call({action:'record_consent', id, consent_record:'Restricted only', consented_at:new Date().toISOString(), public_display_consent:false}))[0], 200);
assert.equal((await call({action:'publish_profile', id}))[0], 409);
profiles.get(id).publication_status = 'published';
assert.equal((await call({action:'set_activation', enabled:true}))[0], 409);
profiles.get(id).publication_status = 'draft';
assert.equal((await call({action:'record_consent', id, consent_record:'Public display approved', consented_at:new Date().toISOString(), public_display_consent:true}))[0], 200);
assert.equal((await call({action:'publish_profile', id}))[1].profile.publication_status, 'published');
assert.equal((await call({action:'set_activation', enabled:true}))[1].enabled, true);
assert.equal((await call({action:'set_activation', enabled:false}))[1].enabled, false);
assert.equal((await call({action:'unpublish_profile', id}))[1].profile.publication_status, 'draft');
assert.equal((await call({action:'archive_profile', id}))[1].profile.publication_status, 'archived');
assert.equal((await call({action:'update_profile', id, profile:{publication_status:'published'}}))[0], 400);
console.log('admin community action: 19 targeted assertions passed');

// Gallery endpoint validation.

const galleryCall = (action, fields = {}, token = 'valid') =>
  call({action, id, ...fields}, token);

const expectGalleryError = async (
  action, fields, status, code
) => {
  const result = await galleryCall(action, fields);
  assert.equal(result[0], status);
  assert.equal(result[1].code, code);
};

profiles.get(id).publication_status = 'draft';

assert.equal(
  (await galleryCall('list_gallery_images', {}, null))[0],
  401
);

assert.equal(
  (await galleryCall('list_gallery_images', {}, 'invalid'))[0],
  401
);

currentUser = {
  id: '33333333-3333-4333-8333-333333333333',
  email: 'user@example.test'
};

assert.equal(
  (await galleryCall('list_gallery_images'))[0],
  403
);

currentUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'admin@example.test'
};

console.log('PASS: Gallery administrator authorization');

await expectGalleryError(
  'list_gallery_images',
  {id: 'invalid'},
  400,
  'INVALID_PROFILE_ID'
);

for (const action of [
  'get_gallery_image',
  'replace_gallery_image',
  'remove_gallery_image'
]) {
  await expectGalleryError(
    action,
    {image_id: 'invalid'},
    400,
    'INVALID_GALLERY_IMAGE_ID'
  );
}

const fakeImageId =
  '55555555-5555-4555-8555-555555555555';

for (const image_ids of [
  null,
  'invalid',
  ['invalid'],
  [fakeImageId, fakeImageId],
  Array(6).fill(fakeImageId)
]) {
  await expectGalleryError(
    'reorder_gallery_images',
    {image_ids},
    400,
    'INVALID_GALLERY_ORDER'
  );
}

assert.equal(
  (await galleryCall(
    'reorder_gallery_images',
    {image_ids: []}
  ))[0],
  200
);

console.log('PASS: Gallery request validation');

for (const image_base64 of [
  null,
  '',
  'invalid!',
  'AAAA',
  '/9j/2Q==',
  'A'.repeat(350000)
]) {
  await expectGalleryError(
    'add_gallery_image',
    {image_base64},
    400,
    'INVALID_IMAGE'
  );
}

await expectGalleryError(
  'add_gallery_image',
  {image_base64: 'A'.repeat(400000)},
  413,
  'REQUEST_TOO_LARGE'
);

assert.equal(galleryImages.size, 0);

console.log('PASS: Invalid image payloads rejected');

const listed = await galleryCall('list_gallery_images');

assert.equal(listed[0], 200);
assert.deepEqual(listed[1].images, []);

console.log('PASS: Empty gallery listing');

await expectGalleryError(
  'get_gallery_image',
  {image_id: fakeImageId},
  404,
  'GALLERY_IMAGE_NOT_FOUND'
);

await expectGalleryError(
  'remove_gallery_image',
  {image_id: fakeImageId},
  404,
  'GALLERY_IMAGE_NOT_FOUND'
);

await expectGalleryError(
  'reorder_gallery_images',
  {image_ids: [fakeImageId]},
  400,
  'INVALID_GALLERY_ORDER'
);

console.log('PASS: Database error mapping');

profiles.get(id).publication_status = 'archived';

for (const [action, fields] of [
  ['add_gallery_image', {}],
  ['replace_gallery_image', {image_id: fakeImageId}],
  ['remove_gallery_image', {image_id: fakeImageId}],
  ['reorder_gallery_images', {image_ids: []}]
]) {
  await expectGalleryError(
    action,
    fields,
    409,
    'PROFILE_ARCHIVED'
  );
}

assert.equal(
  (await galleryCall('list_gallery_images'))[0],
  200
);

profiles.get(id).publication_status = 'draft';

console.log('PASS: Archived gallery mutation protection');

console.log('GALLERY_ENDPOINT_VALIDATION_PART1=PASS');

// Generate real synthetic JPEG fixtures.

const makeJpeg = (red, green, blue) => {
  const width = 16;
  const height = 16;
  const data = new Uint8Array(width * height * 4);

  for (let i = 0; i < data.length; i += 4) {
    data[i] = red;
    data[i + 1] = green;
    data[i + 2] = blue;
    data[i + 3] = 255;
  }

  return Buffer.from(
    encode({width, height, data}, 90).data
  ).toString('base64');
};

const redJpeg = makeJpeg(255, 0, 0);
const blueJpeg = makeJpeg(0, 0, 255);

const expectedHex = base64 => {
  const sanitized = imageValidation.validateCommunityImage(
    new Uint8Array(Buffer.from(base64, 'base64'))
  );

  assert.ok(sanitized);

  return '\\x' +
    Buffer.from(sanitized.bytes).toString('hex');
};

const added = await galleryCall(
  'add_gallery_image',
  {image_base64: redJpeg}
);

assert.equal(added[0], 200);
assert.equal(added[1].images.length, 1);

const firstImage = added[1].images[0].image_id;

assert.equal(added[1].images[0].position, 1);
assert.equal(added[1].images[0].content_type, 'image/jpeg');
assert.equal('image_data' in added[1].images[0], false);

assert.equal(
  galleryImages.get(firstImage).image_data,
  expectedHex(redJpeg)
);

console.log('PASS: Real JPEG upload and sanitization');

const preview = await galleryCall(
  'get_gallery_image',
  {image_id: firstImage}
);

assert.equal(preview[0], 200);
assert.equal(
  preview[1].image.image_data,
  expectedHex(redJpeg)
);
assert.equal(
  preview[1].image.content_type,
  'image/jpeg'
);

console.log('PASS: Authenticated gallery image retrieval');

const replaced = await galleryCall(
  'replace_gallery_image',
  {
    image_id: firstImage,
    image_base64: blueJpeg
  }
);

assert.equal(replaced[0], 200);
assert.equal(replaced[1].images[0].image_id, firstImage);
assert.equal(replaced[1].images[0].position, 1);

assert.equal(
  galleryImages.get(firstImage).image_data,
  expectedHex(blueJpeg)
);

assert.notEqual(
  expectedHex(redJpeg),
  expectedHex(blueJpeg)
);

console.log('PASS: Replacement preserves image identity');

for (let i = 0; i < 4; i++) {
  assert.equal(
    (await galleryCall(
      'add_gallery_image',
      {image_base64: redJpeg}
    ))[0],
    200
  );
}

assert.equal(galleryRows(id).length, 5);

await expectGalleryError(
  'add_gallery_image',
  {image_base64: redJpeg},
  409,
  'GALLERY_LIMIT_REACHED'
);

assert.equal(galleryRows(id).length, 5);

console.log('PASS: Five-image capacity enforcement');

const reversedIds = galleryRows(id)
  .map(row => row.id)
  .reverse();

const reordered = await galleryCall(
  'reorder_gallery_images',
  {image_ids: reversedIds}
);

assert.equal(reordered[0], 200);

assert.deepEqual(
  reordered[1].images.map(row => row.image_id),
  reversedIds
);

assert.deepEqual(
  reordered[1].images.map(row => row.position),
  [1, 2, 3, 4, 5]
);

console.log('PASS: Gallery reordering');

const removed = await galleryCall(
  'remove_gallery_image',
  {image_id: firstImage}
);

assert.equal(removed[0], 200);
assert.equal(removed[1].images.length, 4);
assert.equal(galleryImages.has(firstImage), false);

await expectGalleryError(
  'get_gallery_image',
  {image_id: firstImage},
  404,
  'GALLERY_IMAGE_NOT_FOUND'
);

const reused = await galleryCall(
  'add_gallery_image',
  {image_base64: blueJpeg}
);

assert.equal(reused[0], 200);
assert.equal(reused[1].images.length, 5);
assert.equal(reused[1].images[4].position, 5);

console.log('PASS: Gallery removal and capacity reuse');

console.log('GALLERY_ENDPOINT_LIFECYCLE=PASS');

// Cross-profile gallery isolation.

const otherProfileId =
  '66666666-6666-4666-8666-666666666666';

profiles.set(otherProfileId, {
  ...profiles.get(id),
  id: otherProfileId,
  publication_status: 'draft'
});

const foreignImageId = galleryRows(id)[0].id;

const originalGallery = JSON.stringify(galleryRows(id));

await expectGalleryError(
  'get_gallery_image',
  {
    id: otherProfileId,
    image_id: foreignImageId
  },
  404,
  'GALLERY_IMAGE_NOT_FOUND'
);

await expectGalleryError(
  'replace_gallery_image',
  {
    id: otherProfileId,
    image_id: foreignImageId,
    image_base64: blueJpeg
  },
  404,
  'GALLERY_IMAGE_NOT_FOUND'
);

await expectGalleryError(
  'remove_gallery_image',
  {
    id: otherProfileId,
    image_id: foreignImageId
  },
  404,
  'GALLERY_IMAGE_NOT_FOUND'
);

const otherAdded = await galleryCall(
  'add_gallery_image',
  {
    id: otherProfileId,
    image_base64: blueJpeg
  }
);

assert.equal(otherAdded[0], 200);

const originalOtherGallery =
  JSON.stringify(galleryRows(otherProfileId));

await expectGalleryError(
  'reorder_gallery_images',
  {
    id: otherProfileId,
    image_ids: [foreignImageId]
  },
  400,
  'INVALID_GALLERY_ORDER'
);

assert.equal(
  JSON.stringify(galleryRows(id)),
  originalGallery
);

assert.equal(
  JSON.stringify(galleryRows(otherProfileId)),
  originalOtherGallery
);

console.log('PASS: Cross-profile gallery isolation');

// Archived profiles retain administrator preview access.

profiles.get(id).publication_status = 'archived';

const archivedList = await galleryCall(
  'list_gallery_images'
);

assert.equal(archivedList[0], 200);
assert.equal(archivedList[1].images.length, 5);

const archivedPreview = await galleryCall(
  'get_gallery_image',
  {image_id: foreignImageId}
);

assert.equal(archivedPreview[0], 200);

assert.equal(
  archivedPreview[1].image.image_data,
  galleryImages.get(foreignImageId).image_data
);

await expectGalleryError(
  'replace_gallery_image',
  {
    image_id: foreignImageId,
    image_base64: blueJpeg
  },
  409,
  'PROFILE_ARCHIVED'
);

await expectGalleryError(
  'remove_gallery_image',
  {image_id: foreignImageId},
  409,
  'PROFILE_ARCHIVED'
);

assert.equal(
  JSON.stringify(galleryRows(id)),
  originalGallery
);

console.log('PASS: Archived administrator read-only access');

console.log('GALLERY_ADMIN_SECURITY=PASS');
