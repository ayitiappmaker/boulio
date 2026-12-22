import { getCurrentSession } from '@/lib/auth';
import { readExpoPublicEnv } from '@/lib/expoPublicEnv';

const baseUrl = readExpoPublicEnv(
  'EXPO_PUBLIC_SUPABASE_URL'
).replace(/\/$/, '');

const anonKey = readExpoPublicEnv(
  'EXPO_PUBLIC_SUPABASE_ANON_KEY'
);

const functionPath = '/functions/v1/admin-community-action';

export type CommunityPublicationStatus =
  | 'draft'
  | 'published'
  | 'archived';

export type CommunityAdminCategory =
  | 'food'
  | 'barbers'
  | 'beauty'
  | 'automotive'
  | 'professional'
  | 'other';

export type CommunityAdminLanguage =
  | 'ht'
  | 'en'
  | 'fr'
  | 'es'
  | 'pt';

export type CommunityAdminProfileInput = {
  professional_name: string;
  business_name?: string | null;
  category: CommunityAdminCategory;
  subcategory: string;
  city: string;
  state: string;
  service_description: string;
  service_area?: string | null;
  about?: string | null;
  services?: { name: string; price?: string | null }[];
  languages_spoken?: CommunityAdminLanguage[];
  phone_number?: string | null;
  whatsapp_number?: string | null;
  website_url?: string | null;
  share_url?: string | null;
};

export type CommunityAdminProfile =
  CommunityAdminProfileInput & {
    id: string;
    photo_url?: string | null;
    publication_status: CommunityPublicationStatus;
    created_at: string;
    services: { name: string; price?: string | null }[];
    languages_spoken: CommunityAdminLanguage[];
  };

export type CommunityAdminImage = {
  image_data: string;
  content_type: 'image/jpeg';
};

export type CommunityAdminGalleryImage = {
  image_id: string;
  position: number;
  content_type: 'image/jpeg';
  created_at: string;
  updated_at: string;
};

export type CommunityAdminConsent = {
  profile_id: string;
  consent_record: string;
  consented_at: string;
  public_display_consent: boolean;
};

export type CommunityAdminOverview = {
  enabled: boolean;
  counts: Record<CommunityPublicationStatus, number>;
};

export type CommunityAdminError = {
  ok: false;
  code: string;
  message: string;
};

export type CommunityAdminResult<T> =
  | ({ ok: true } & T)
  | CommunityAdminError;

export type CommunityAdminRequest =
  | { action: 'overview' }
  | { action: 'list_profiles' }
  | { action: 'get_profile'; id: string }
  | {
      action: 'create_profile';
      profile: CommunityAdminProfileInput;
    }
  | {
      action: 'update_profile';
      id: string;
      profile: Partial<CommunityAdminProfileInput>;
    }
  | {
      action: 'record_consent';
      id: string;
      consent_record: string;
      consented_at: string;
      public_display_consent: boolean;
    }
  | { action: 'publish_profile'; id: string }
  | { action: 'unpublish_profile'; id: string }
  | { action: 'archive_profile'; id: string }
  | { action: 'upload_profile_image'; id: string; image_base64: string }
  | { action: 'get_profile_image'; id: string }
  | { action: 'remove_profile_image'; id: string }
  | { action: 'list_gallery_images'; id: string }
  | { action: 'add_gallery_image'; id: string; image_base64: string }
  | { action: 'get_gallery_image'; id: string; image_id: string }
  | {
      action: 'replace_gallery_image';
      id: string;
      image_id: string;
      image_base64: string;
    }
  | { action: 'remove_gallery_image'; id: string; image_id: string }
  | { action: 'reorder_gallery_images'; id: string; image_ids: string[] }
  | { action: 'set_activation'; enabled: boolean };

const error = (
  code: string,
  message: string
): CommunityAdminError => ({
  ok: false,
  code,
  message,
});

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isProfile(value: unknown): boolean {
  return isObject(value)
    && typeof value.id === 'string'
    && typeof value.professional_name === 'string'
    && typeof value.category === 'string'
    && typeof value.subcategory === 'string'
    && typeof value.city === 'string'
    && typeof value.state === 'string'
    && typeof value.service_description === 'string'
    && typeof value.created_at === 'string'
    && ['draft', 'published', 'archived'].includes(
      String(value.publication_status)
    )
    && Array.isArray(value.services)
    && Array.isArray(value.languages_spoken);
}

function isConsent(value: unknown): boolean {
  return isObject(value)
    && typeof value.profile_id === 'string'
    && typeof value.consent_record === 'string'
    && typeof value.consented_at === 'string'
    && typeof value.public_display_consent === 'boolean';
}

function isGalleryList(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 5) {
    return false;
  }

  const ids = new Set<string>();
  const positions = new Set<number>();

  for (const image of value) {
    if (
      !isObject(image) ||
      typeof image.image_id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(image.image_id) ||
      typeof image.position !== 'number' ||
      !Number.isInteger(image.position) ||
      image.position < 1 ||
      image.position > 5 ||
      image.content_type !== 'image/jpeg' ||
      typeof image.created_at !== 'string' ||
      typeof image.updated_at !== 'string'
    ) {
      return false;
    }

    const id = image.image_id.toLowerCase();

    if (ids.has(id) || positions.has(image.position)) {
      return false;
    }

    ids.add(id);
    positions.add(image.position);
  }

  return true;
}

function validResponse(
  request: CommunityAdminRequest,
  payload: Record<string, unknown>
): boolean {
  switch (request.action) {
    case 'overview': {
      const counts = payload.counts;
      return typeof payload.enabled === 'boolean'
        && isObject(counts)
        && ['draft', 'published', 'archived'].every(status => {
          const count = counts[status];
          return typeof count === 'number'
            && Number.isSafeInteger(count)
            && count >= 0;
        });
    }
    case 'list_profiles':
      return Array.isArray(payload.profiles)
        && payload.profiles.every(isProfile);
    case 'get_profile':
      return isProfile(payload.profile)
        && (payload.consent === null || isConsent(payload.consent));
    case 'create_profile':
    case 'update_profile':
    case 'publish_profile':
    case 'unpublish_profile':
    case 'archive_profile':
    case 'upload_profile_image':
    case 'remove_profile_image':
      return isProfile(payload.profile);
    case 'get_profile_image': {
      const image = payload.image;

      if (image === null) return true;

      return isObject(image)
        && image.content_type === 'image/jpeg'
        && typeof image.image_data === 'string'
        && image.image_data.length <= 512002
        && /^\\x(?:[0-9a-fA-F]{2})+$/.test(image.image_data);
    }
    case 'list_gallery_images':
    case 'add_gallery_image':
    case 'replace_gallery_image':
    case 'remove_gallery_image':
    case 'reorder_gallery_images':
      return isGalleryList(payload.images);

    case 'get_gallery_image': {
      const image = payload.image;

      return isObject(image)
        && image.content_type === 'image/jpeg'
        && typeof image.image_data === 'string'
        && image.image_data.length <= 512002
        && /^\\x(?:[0-9a-fA-F]{2})+$/.test(image.image_data);
    }

    case 'record_consent':
      return isConsent(payload.consent);
    case 'set_activation':
      return payload.enabled === request.enabled;
  }
}

async function sendRequest<T>(
  body: CommunityAdminRequest
): Promise<CommunityAdminResult<T>> {
  if (!baseUrl || !anonKey) {
    return error(
      'COMMUNITY_ADMIN_NOT_CONFIGURED',
      'Community administration is not configured.'
    );
  }

  try {
    const session = await getCurrentSession();

    if (!session?.access_token) {
      return error(
        'UNAUTHENTICATED',
        'Administrator authentication is required.'
      );
    }

    const response = await fetch(
      `${baseUrl}${functionPath}`,
      {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }
    );

    const payload = await response.json().catch(() => null);

    if (!payload || typeof payload !== 'object') {
      return error(
        'COMMUNITY_ADMIN_INVALID_RESPONSE',
        'Community administration returned an invalid response.'
      );
    }

    if (!response.ok || payload.ok !== true) {
      return error(
        typeof payload.code === 'string'
          ? payload.code
          : 'COMMUNITY_ADMIN_REQUEST_FAILED',
        'Community administration request was unsuccessful.'
      );
    }

    if (!validResponse(body, payload)) {
      return error(
        'COMMUNITY_ADMIN_INVALID_RESPONSE',
        'Community administration returned an invalid response.'
      );
    }

    return payload as CommunityAdminResult<T>;
  } catch {
    return error(
      'COMMUNITY_ADMIN_REQUEST_FAILED',
      'Community administration is unavailable.'
    );
  }
}

export function fetchAdminCommunityOverview() {
  return sendRequest<CommunityAdminOverview>({
    action: 'overview',
  });
}

export function listAdminCommunityProfiles() {
  return sendRequest<{
    profiles: CommunityAdminProfile[];
  }>({
    action: 'list_profiles',
  });
}

export function getAdminCommunityProfile(id: string) {
  return sendRequest<{
    profile: CommunityAdminProfile;
    consent: CommunityAdminConsent | null;
  }>({
    action: 'get_profile',
    id,
  });
}

export function createAdminCommunityProfile(
  profile: CommunityAdminProfileInput
) {
  return sendRequest<{ profile: CommunityAdminProfile }>({
    action: 'create_profile',
    profile,
  });
}

export function updateAdminCommunityProfile(
  id: string,
  profile: Partial<CommunityAdminProfileInput>
) {
  return sendRequest<{ profile: CommunityAdminProfile }>({
    action: 'update_profile',
    id,
    profile,
  });
}

export function recordAdminCommunityConsent(
  id: string,
  consent: Omit<CommunityAdminConsent, 'profile_id'>
) {
  return sendRequest<{ consent: CommunityAdminConsent }>({
    action: 'record_consent',
    id,
    consent_record: consent.consent_record,
    consented_at: consent.consented_at,
    public_display_consent: consent.public_display_consent,
  });
}

export function publishAdminCommunityProfile(id: string) {
  return sendRequest<{ profile: CommunityAdminProfile }>({
    action: 'publish_profile',
    id,
  });
}

export function unpublishAdminCommunityProfile(id: string) {
  return sendRequest<{ profile: CommunityAdminProfile }>({
    action: 'unpublish_profile',
    id,
  });
}

export function archiveAdminCommunityProfile(id: string) {
  return sendRequest<{ profile: CommunityAdminProfile }>({
    action: 'archive_profile',
    id,
  });
}

export function setAdminCommunityActivation(enabled: boolean) {
  return sendRequest<{ enabled: boolean }>({
    action: 'set_activation',
    enabled,
  });
}


export function uploadAdminCommunityProfileImage(
  id: string,
  imageBase64: string
) {
  return sendRequest<{ profile: CommunityAdminProfile }>({
    action: 'upload_profile_image',
    id,
    image_base64: imageBase64,
  });
}

export function getAdminCommunityProfileImage(id: string) {
  return sendRequest<{ image: CommunityAdminImage | null }>({
    action: 'get_profile_image',
    id,
  });
}

export function removeAdminCommunityProfileImage(id: string) {
  return sendRequest<{ profile: CommunityAdminProfile }>({
    action: 'remove_profile_image',
    id,
  });
}

export function listAdminCommunityGalleryImages(id: string) {
  return sendRequest<{ images: CommunityAdminGalleryImage[] }>({
    action: 'list_gallery_images',
    id,
  });
}

export function addAdminCommunityGalleryImage(
  id: string,
  imageBase64: string
) {
  return sendRequest<{ images: CommunityAdminGalleryImage[] }>({
    action: 'add_gallery_image',
    id,
    image_base64: imageBase64,
  });
}

export function getAdminCommunityGalleryImage(
  id: string,
  imageId: string
) {
  return sendRequest<{ image: CommunityAdminImage }>({
    action: 'get_gallery_image',
    id,
    image_id: imageId,
  });
}

export function replaceAdminCommunityGalleryImage(
  id: string,
  imageId: string,
  imageBase64: string
) {
  return sendRequest<{ images: CommunityAdminGalleryImage[] }>({
    action: 'replace_gallery_image',
    id,
    image_id: imageId,
    image_base64: imageBase64,
  });
}

export function removeAdminCommunityGalleryImage(
  id: string,
  imageId: string
) {
  return sendRequest<{ images: CommunityAdminGalleryImage[] }>({
    action: 'remove_gallery_image',
    id,
    image_id: imageId,
  });
}

export function reorderAdminCommunityGalleryImages(
  id: string,
  imageIds: string[]
) {
  return sendRequest<{ images: CommunityAdminGalleryImage[] }>({
    action: 'reorder_gallery_images',
    id,
    image_ids: imageIds,
  });
}
