import { validateCommunityImage, MAX_IMAGE_BYTES } from '../_shared/communityImageValidation.mjs';

// Administrator-only Community directory management. No fulfillment secret is used.
declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (request: Request) => Promise<Response>): void };
const actions = new Set(['overview', 'list_profiles', 'get_profile', 'create_profile', 'update_profile',
  'record_consent', 'publish_profile', 'unpublish_profile', 'archive_profile', 'set_activation',
  'upload_profile_image', 'get_profile_image', 'remove_profile_image',
  'list_gallery_images', 'add_gallery_image', 'get_gallery_image',
  'replace_gallery_image', 'remove_gallery_image',
  'reorder_gallery_images']);
const subcategories: Record<string, readonly string[]> = {
  food: ['restaurants', 'home_cooks', 'catering', 'bakeries'],
  barbers: ['haircuts', 'beard_care'], beauty: ['braiding', 'nails', 'makeup'],
  automotive: ['auto_repair', 'detailing'],
  professional: ['tax_accounting', 'tax_services', 'legal', 'consulting'],
  other: ['cleaning', 'handyman', 'childcare'],
};
const languages = new Set(['ht', 'en', 'fr', 'es', 'pt']);
const fields = new Set(['professional_name', 'business_name', 'category', 'subcategory',
  'city', 'state', 'service_description', 'service_area', 'about', 'services', 'languages_spoken',
  'phone_number', 'whatsapp_number', 'website_url', 'share_url']);
const required = ['professional_name', 'category', 'subcategory', 'city', 'state', 'service_description'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'};
const response = (status: number, data: unknown) => Response.json(data, {status, headers: cors});
const fail = (status: number, code: string) => response(status, {ok: false, code});
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max;

export function validateProfile(input: unknown, existing?: Record<string, unknown>): Record<string, unknown> | null {
  if (!object(input) || Object.keys(input).some(k => !fields.has(k))) return null;
  const data = {...existing, ...input};
  if (required.some(k => !str(data[k], k === 'service_description' ? 1000 : k === 'subcategory' ? 80 : 120))) return null;
  if (typeof data.category !== 'string' || !subcategories[data.category]?.includes(data.subcategory as string)) return null;
  if (typeof data.state !== 'string' || !/^[A-Z]{2}$/.test(data.state)) return null;
  const lengths: Record<string, number> = {business_name: 120, service_area: 300, about: 2000};
  for (const [k, max] of Object.entries(lengths)) if (data[k] != null && !str(data[k], max)) return null;
  for (const k of ['photo_url', 'website_url', 'share_url']) {
    if (data[k] == null) continue;
    if (!str(data[k], 2048)) return null;
    try { if (new URL(data[k] as string).protocol !== 'https:') return null; } catch { return null; }
  }
  for (const k of ['phone_number', 'whatsapp_number'])
    if (data[k] != null && (typeof data[k] !== 'string' || !/^\+?[0-9 ()-]{7,25}$/.test(data[k] as string))) return null;
  if (!Array.isArray(data.languages_spoken) || data.languages_spoken.some(v => typeof v !== 'string' || !languages.has(v))) return null;
  if (!Array.isArray(data.services) || data.services.length > 30 || data.services.some(v =>
    !object(v) || Object.keys(v).some(k => !['name', 'price'].includes(k)) ||
    !str(v.name, 120) || (v.price != null && !str(v.price, 80)))) return null;
  return input;
}

export function isAllowed(user: {id?: string; email?: string}, emails: string, ids: string): boolean {
  const allowedEmails = emails.split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
  const allowedIds = ids.split(',').map(v => v.trim()).filter(v => uuid.test(v));
  if (!allowedEmails.length && !allowedIds.length) return false;
  return (!!user.email && allowedEmails.includes(user.email.toLowerCase())) || (!!user.id && allowedIds.includes(user.id));
}

const base = Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '');
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const emails = Deno.env.get('FULFILLMENT_ADMIN_EMAILS') ?? '';
const ids = Deno.env.get('FULFILLMENT_ADMIN_USER_IDS') ?? '';
const headers = () => ({apikey: key!, Authorization: `Bearer ${key!}`, 'Content-Type': 'application/json'});
async function db(path: string, init: RequestInit = {}) {
  const res = await fetch(`${base}/rest/v1/${path}`, {signal: AbortSignal.timeout(8000), ...init,
    headers: {...headers(), ...init.headers}});
  if (!res.ok) throw new Error(`database status ${res.status}`);
  if (res.status === 204) return null;
  return await res.json();
}
const profilePath = (id: string) => `community_profiles?id=eq.${encodeURIComponent(id)}&select=*`;
const readProfile = async (id: string) => (await db(profilePath(id)) as Record<string, unknown>[])[0] ?? null;
const readConsent = async (id: string) => (await db(`community_profile_consents?profile_id=eq.${encodeURIComponent(id)}&select=*`) as Record<string, unknown>[])[0] ?? null;
async function countProfiles(status: string): Promise<number> {
  const result = await fetch(`${base}/rest/v1/community_profiles?publication_status=eq.${status}&select=id&limit=0`, {
    headers: {...headers(), Prefer: 'count=exact'}, signal: AbortSignal.timeout(8000),
  });
  if (!result.ok) throw new Error('count unavailable');
  const count = Number(result.headers.get('content-range')?.split('/')[1]);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('invalid count');
  return count;
}
const write = (method: string, body: unknown) => ({method, body: JSON.stringify(body),
  headers: {'Prefer': 'return=representation'}});


function validateImagePayload(encoded: unknown) {
  if (
    typeof encoded !== 'string' ||
    encoded.length < 4 ||
    encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
    encoded.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
  ) {
    return null;
  }

  let bytes: Uint8Array;

  try {
    bytes = Uint8Array.from(
      atob(encoded),
      char => char.charCodeAt(0)
    );
  } catch {
    return null;
  }

  const validated = validateCommunityImage(bytes);

  if (!validated) {
    return null;
  }

  return validated;
}

const MAX_REQUEST_BYTES = 400000;

class RequestTooLarge extends Error {}

class GalleryActionError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

async function readBoundedBody(req: Request): Promise<unknown> {
  const declared = req.headers.get('content-length');

  if (declared !== null && Number(declared) > MAX_REQUEST_BYTES) {
    throw new RequestTooLarge();
  }

  if (!req.body) throw new Error('Missing request body');

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;

      total += value.byteLength;

      if (total > MAX_REQUEST_BYTES) {
        await reader.cancel().catch(() => {});
        throw new RequestTooLarge();
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return JSON.parse(
    new TextDecoder('utf-8', {fatal: true}).decode(bytes)
  );
}

export async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return response(200, {ok: true});
  if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
  const token = req.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return fail(401, 'UNAUTHENTICATED');
  if (!base || !key || !(emails.split(',').some(v => v.trim()) || ids.split(',').some(v => uuid.test(v.trim())))) return fail(503, 'ADMIN_NOT_CONFIGURED');
  let user: {id?: string; email?: string};
  try {
    const auth = await fetch(`${base}/auth/v1/user`, {headers: {apikey: key, Authorization: `Bearer ${token}`}, signal: AbortSignal.timeout(8000)});
    if (!auth.ok) return fail(401, 'UNAUTHENTICATED');
    user = await auth.json();
    if (!user?.id || !uuid.test(user.id)) return fail(401, 'UNAUTHENTICATED');
  } catch { return fail(503, 'AUTH_UNAVAILABLE'); }
  if (!isAllowed(user, emails, ids)) return fail(403, 'ADMIN_ACCESS_DENIED');
  let body: Record<string, unknown>;
  try {
    const parsed = await readBoundedBody(req);
    if (!object(parsed)) return fail(400, 'INVALID_REQUEST');
    body = parsed;
  } catch (error) {
    if (error instanceof RequestTooLarge) {
      return fail(413, 'REQUEST_TOO_LARGE');
    }
    return fail(400, 'INVALID_REQUEST');
  }
  if (typeof body.action !== 'string' || !actions.has(body.action)) return fail(400, 'INVALID_ACTION');
  const action = body.action;
  const id = body.id;
  if (['get_profile', 'update_profile', 'record_consent', 'publish_profile', 'unpublish_profile', 'archive_profile',
    'upload_profile_image', 'get_profile_image',
    'remove_profile_image',
    'list_gallery_images', 'add_gallery_image', 'get_gallery_image',
    'replace_gallery_image', 'remove_gallery_image',
    'reorder_gallery_images'].includes(action)
    && (typeof id !== 'string' || !uuid.test(id))) return fail(400, 'INVALID_PROFILE_ID');
  try {
    if ([
      'get_gallery_image',
      'replace_gallery_image',
      'remove_gallery_image'
    ].includes(action)) {
      if (
        typeof body.image_id !== 'string' ||
        !uuid.test(body.image_id)
      ) {
        return fail(400, 'INVALID_GALLERY_IMAGE_ID');
      }
    }

    if (action === 'reorder_gallery_images') {
      const imageIds = body.image_ids;

      if (
        !Array.isArray(imageIds) ||
        imageIds.length > 5 ||
        imageIds.some(
          value => typeof value !== 'string' || !uuid.test(value)
        ) ||
        new Set(
          imageIds.map(value => value.toLowerCase())
        ).size !== imageIds.length
      ) {
        return fail(400, 'INVALID_GALLERY_ORDER');
      }
    }

    if (action === 'overview') {
      const [activation, draft, published, archived] = await Promise.all([
        db('community_activation_controls?singleton=eq.true&select=enabled'),
        countProfiles('draft'), countProfiles('published'), countProfiles('archived')]);
      const counts = {draft, published, archived};
      return response(200, {ok: true, enabled: (activation as {enabled: boolean}[])[0]?.enabled === true, counts});
    }
    if (action === 'list_profiles') {
      const rows = await db('community_profiles?select=*&order=created_at.desc&limit=200');
      return response(200, {ok: true, profiles: rows});
    }
    if (action === 'get_profile') {
      const profile = await readProfile(id as string);
      if (!profile) return fail(404, 'PROFILE_NOT_FOUND');
      return response(200, {ok: true, profile, consent: await readConsent(id as string)});
    }
    if (action === 'create_profile') {
      const input = body.profile;
      if (!validateProfile(input, {services: [], languages_spoken: []})) return fail(400, 'INVALID_PROFILE');
      const rows = await db('community_profiles', write('POST', {...input as object, publication_status: 'draft'}));
      return response(201, {ok: true, profile: (rows as unknown[])[0]});
    }
    if (action === 'update_profile') {
      const profile = await readProfile(id as string);
      if (!profile) return fail(404, 'PROFILE_NOT_FOUND');
      if (!validateProfile(body.profile, profile)) return fail(400, 'INVALID_PROFILE');
      const rows = await db(profilePath(id as string), write('PATCH', body.profile));
      return response(200, {ok: true, profile: (rows as unknown[])[0]});
    }

    if (action === 'upload_profile_image') {
      const profileId = id as string;

      if (!await readProfile(profileId)) {
        return fail(404, 'PROFILE_NOT_FOUND');
      }

      const validated = validateImagePayload(body.image_base64);

      if (!validated) {
        return fail(400, 'INVALID_IMAGE');
      }

      const imageBase = Deno.env.get(
        'COMMUNITY_PUBLIC_IMAGE_BASE_URL'
      )?.replace(/\/$/, '');

      if (!imageBase) {
        return fail(503, 'IMAGE_DELIVERY_NOT_CONFIGURED');
      }

      let photoUrl: string;

      try {
        const url = new URL(imageBase);

        if (
          (
            url.protocol !== 'https:' &&
            !(
              Deno.env.get('COMMUNITY_SANDBOX_HTTP_ENABLED') === 'true' &&
              url.protocol === 'http:' &&
              ['localhost', '127.0.0.1'].includes(url.hostname)
            )
          ) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        ) {
          return fail(503, 'IMAGE_DELIVERY_NOT_CONFIGURED');
        }

        photoUrl = `${imageBase}/${profileId}`;
      } catch {
        return fail(503, 'IMAGE_DELIVERY_NOT_CONFIGURED');
      }

      const hex = Array.from(
        validated.bytes,
        byte => byte.toString(16).padStart(2, '0')
      ).join('');

      await db('rpc/community_store_profile_image', {
        method: 'POST',
        body: JSON.stringify({
          p_profile_id: profileId,
          p_image_data: '\\x' + hex,
          p_content_type: validated.contentType,
          p_photo_url: photoUrl
        })
      });

      return response(200, {
        ok: true,
        profile: await readProfile(profileId)
      });
    }

    if (action === 'get_profile_image') {
      const profileId = id as string;

      if (!await readProfile(profileId)) {
        return fail(404, 'PROFILE_NOT_FOUND');
      }

      const rows = await db(
        `community_profile_images?profile_id=eq.${profileId}` +
        '&select=image_data,content_type'
      ) as {
        image_data: string;
        content_type: string;
      }[];

      return Response.json({
        ok: true,
        image: rows[0] ?? null
      }, {
        status: 200,
        headers: {
          ...cors,
          'Cache-Control': 'private, no-store'
        }
      });
    }

    if (action === 'remove_profile_image') {
      const profileId = id as string;

      if (!await readProfile(profileId)) {
        return fail(404, 'PROFILE_NOT_FOUND');
      }

      await db('rpc/community_remove_profile_image', {
        method: 'POST',
        body: JSON.stringify({
          p_profile_id: profileId
        })
      });

      return response(200, {
        ok: true,
        profile: await readProfile(profileId)
      });
    }

    if ([
      'list_gallery_images',
      'add_gallery_image',
      'get_gallery_image',
      'replace_gallery_image',
      'remove_gallery_image',
      'reorder_gallery_images'
    ].includes(action)) {
      const profileId = id as string;
      const profile = await readProfile(profileId);

      if (!profile) {
        return fail(404, 'PROFILE_NOT_FOUND');
      }

      const galleryResponse = (data: unknown) =>
        Response.json(data, {
          status: 200,
          headers: {
            ...cors,
            'Cache-Control': 'private, no-store'
          }
        });

      const galleryRpc = async (
        name: string,
        params: Record<string, unknown>
      ) => {
        const result = await fetch(
          `${base}/rest/v1/rpc/${name}`,
          {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify(params),
            signal: AbortSignal.timeout(8000)
          }
        );

        if (!result.ok) {
          const error = await result.json().catch(() => null);

          if (error?.code === 'P0001') {
            const knownErrors: Record<string, string> = {
              'Gallery image limit reached':
                'GALLERY_LIMIT_REACHED',
              'Community profile not found or archived':
                'PROFILE_ARCHIVED',
              'Gallery image not found':
                'GALLERY_IMAGE_NOT_FOUND',
              'Invalid gallery ordering':
                'INVALID_GALLERY_ORDER',
              'Invalid gallery image identifiers':
                'INVALID_GALLERY_ORDER'
            };

            const code = knownErrors[error.message];

            if (typeof code === 'string') {
              throw new GalleryActionError(code);
            }
          }

          throw new Error('Gallery database unavailable');
        }

        if (result.status === 204) return null;

        return await result.json();
      };

      const readGallery = () =>
        galleryRpc('community_get_admin_gallery', {
          p_profile_id: profileId
        });

      if (action === 'list_gallery_images') {
        return galleryResponse({
          ok: true,
          images: await readGallery()
        });
      }

      if (action === 'get_gallery_image') {
        const imageId = body.image_id as string;

        const rows = await db(
          `community_profile_gallery_images?profile_id=eq.${profileId}` +
          `&id=eq.${imageId}` +
          '&select=image_data,content_type'
        ) as {
          image_data: string;
          content_type: string;
        }[];

        if (!rows.length) {
          return fail(404, 'GALLERY_IMAGE_NOT_FOUND');
        }

        return galleryResponse({
          ok: true,
          image: rows[0]
        });
      }

      if (profile.publication_status === 'archived') {
        return fail(409, 'PROFILE_ARCHIVED');
      }

      if (
        action === 'add_gallery_image' ||
        action === 'replace_gallery_image'
      ) {
        const validated = validateImagePayload(body.image_base64);

        if (!validated) {
          return fail(400, 'INVALID_IMAGE');
        }

        const hex = Array.from(
          validated.bytes,
          byte => byte.toString(16).padStart(2, '0')
        ).join('');

        if (action === 'add_gallery_image') {
          await galleryRpc('community_add_gallery_image', {
            p_profile_id: profileId,
            p_image_data: '\\x' + hex
          });
        } else {
          await galleryRpc('community_replace_gallery_image', {
            p_profile_id: profileId,
            p_image_id: body.image_id,
            p_image_data: '\\x' + hex
          });
        }
      }

      if (action === 'remove_gallery_image') {
        await galleryRpc('community_remove_gallery_image', {
          p_profile_id: profileId,
          p_image_id: body.image_id
        });
      }

      if (action === 'reorder_gallery_images') {
        await galleryRpc('community_reorder_gallery_images', {
          p_profile_id: profileId,
          p_image_ids: body.image_ids
        });
      }

      return galleryResponse({
        ok: true,
        images: await readGallery()
      });
    }

    if (action === 'record_consent') {
      if (!str(body.consent_record, 1000) || typeof body.public_display_consent !== 'boolean' ||
          typeof body.consented_at !== 'string' || !Number.isFinite(Date.parse(body.consented_at))) return fail(400, 'INVALID_CONSENT');
      if (!await readProfile(id as string)) return fail(404, 'PROFILE_NOT_FOUND');
      const rows = await db('community_profile_consents?on_conflict=profile_id', {
        ...write('POST', {profile_id: id, consent_record: body.consent_record,
          consented_at: body.consented_at, public_display_consent: body.public_display_consent}),
        headers: {'Prefer': 'resolution=merge-duplicates,return=representation'},
      });
      return response(200, {ok: true, consent: (rows as unknown[])[0]});
    }
    if (action === 'publish_profile') {
      const profile = await readProfile(id as string);
      if (!profile) return fail(404, 'PROFILE_NOT_FOUND');
      if ((await readConsent(id as string))?.public_display_consent !== true) return fail(409, 'PUBLIC_CONSENT_REQUIRED');
      const rows = await db(profilePath(id as string), write('PATCH', {publication_status: 'published'}));
      return response(200, {ok: true, profile: (rows as unknown[])[0]});
    }
    if (action === 'unpublish_profile' || action === 'archive_profile') {
      if (!await readProfile(id as string)) return fail(404, 'PROFILE_NOT_FOUND');
      const rows = await db(profilePath(id as string), write('PATCH', {publication_status: action === 'archive_profile' ? 'archived' : 'draft'}));
      return response(200, {ok: true, profile: (rows as unknown[])[0]});
    }
    if (typeof body.enabled !== 'boolean') return fail(400, 'INVALID_ACTIVATION');
    if (body.enabled) {
      const restricted = await db('community_profiles?publication_status=eq.published&select=id');
      for (const row of restricted as {id: string}[])
        if ((await readConsent(row.id))?.public_display_consent !== true) return fail(409, 'RESTRICTED_CONSENT_LISTINGS');
    }
    const rows = await db('community_activation_controls?singleton=eq.true', write('PATCH', {enabled: body.enabled}));
    if (!(rows as unknown[]).length) return fail(503, 'ACTIVATION_UNAVAILABLE');
    return response(200, {ok: true, enabled: body.enabled});
  } catch (error) {
    if (error instanceof GalleryActionError) {
      const statuses: Record<string, number> = {
        GALLERY_LIMIT_REACHED: 409,
        PROFILE_ARCHIVED: 409,
        GALLERY_IMAGE_NOT_FOUND: 404,
        INVALID_GALLERY_ORDER: 400
      };

      return fail(statuses[error.code] ?? 503, error.code);
    }

    return fail(503, 'COMMUNITY_ADMIN_UNAVAILABLE');
  }
}

if ((import.meta as ImportMeta & {main?: boolean}).main) Deno.serve(handle);
