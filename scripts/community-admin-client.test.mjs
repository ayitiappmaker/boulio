import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/lib/adminCommunity.ts', import.meta.url),
  'utf8'
);

const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;

const id = '11111111-1111-4111-8111-111111111111';

const input = {
  professional_name: 'Synthetic Provider',
  category: 'professional',
  subcategory: 'tax_services',
  city: 'Atlanta',
  state: 'GA',
  service_description: 'Synthetic test',
  services: [],
  languages_spoken: ['ht', 'en'],
};

const profile = {
  ...input,
  id,
  publication_status: 'draft',
  created_at: '2026-12-21T00:00:00Z',
};

const consent = {
  profile_id: id,
  consent_record: 'Synthetic public consent',
  consented_at: '2026-12-21T00:00:00Z',
  public_display_consent: true,
};

function setup({
  payload = {},
  status = 200,
  session = { access_token: 'test-token' },
  configured = true,
  networkFailure = false,
  invalidJson = false,
} = {}) {
  const calls = [];
  const module = { exports: {} };

  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require(path) {
      if (path === '@/lib/auth') {
        return {
          getCurrentSession: async () => session,
        };
      }

      if (path === '@/lib/expoPublicEnv') {
        return {
          readExpoPublicEnv: key => {
            if (!configured) return '';

            return key === 'EXPO_PUBLIC_SUPABASE_URL'
              ? 'https://sandbox.example.test/'
              : 'test-anon-key';
          },
        };
      }

      throw new Error(path);
    },

    fetch: async (url, options) => {
      calls.push({ url, options });

      if (networkFailure) throw new Error('offline');

      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => {
          if (invalidJson) throw new Error('invalid JSON');
          return payload;
        },
      };
    },
  });

  return { api: module.exports, calls };
}

const cases = [
  [
    'fetchAdminCommunityOverview',
    [],
    { action: 'overview' },
    { enabled: false, counts: {
      draft: 0, published: 1, archived: 0,
    } },
  ],
  [
    'listAdminCommunityProfiles',
    [],
    { action: 'list_profiles' },
    { profiles: [profile] },
  ],
  [
    'getAdminCommunityProfile',
    [id],
    { action: 'get_profile', id },
    { profile, consent: null },
  ],
  [
    'createAdminCommunityProfile',
    [input],
    { action: 'create_profile', profile: input },
    { profile },
    201,
  ],
  [
    'updateAdminCommunityProfile',
    [id, { city: 'Miami' }],
    { action: 'update_profile', id, profile: { city: 'Miami' } },
    { profile: { ...profile, city: 'Miami' } },
  ],
  [
    'recordAdminCommunityConsent',
    [id, consent],
    {
      action: 'record_consent',
      id,
      consent_record: consent.consent_record,
      consented_at: consent.consented_at,
      public_display_consent: true,
    },
    { consent },
  ],
  [
    'publishAdminCommunityProfile',
    [id],
    { action: 'publish_profile', id },
    { profile: { ...profile, publication_status: 'published' } },
  ],
  [
    'unpublishAdminCommunityProfile',
    [id],
    { action: 'unpublish_profile', id },
    { profile },
  ],
  [
    'archiveAdminCommunityProfile',
    [id],
    { action: 'archive_profile', id },
    { profile: { ...profile, publication_status: 'archived' } },
  ],
  [
    'setAdminCommunityActivation',
    [false],
    { action: 'set_activation', enabled: false },
    { enabled: false },
  ],
];

for (const [method, args, body, result, status = 200] of cases) {
  test(`${method}: authenticated request and valid response`, async () => {
    const { api, calls } = setup({
      payload: { ok: true, ...result },
      status,
    });

    const response = await api[method](...args);

    assert.equal(response.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      'https://sandbox.example.test/functions/v1/admin-community-action'
    );
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers.apikey, 'test-anon-key');
    assert.equal(
      calls[0].options.headers.Authorization,
      'Bearer test-token'
    );
    assert.deepEqual(JSON.parse(calls[0].options.body), body);
  });

  test(`${method}: rejects incomplete success response`, async () => {
    const { api } = setup({ payload: { ok: true } });
    const response = await api[method](...args);

    assert.equal(response.ok, false);
    assert.equal(response.code, 'COMMUNITY_ADMIN_INVALID_RESPONSE');
  });
}

test('missing configuration prevents HTTP request', async () => {
  const { api, calls } = setup({ configured: false });
  const result = await api.fetchAdminCommunityOverview();

  assert.equal(result.code, 'COMMUNITY_ADMIN_NOT_CONFIGURED');
  assert.equal(calls.length, 0);
});

test('missing session prevents HTTP request', async () => {
  const { api, calls } = setup({ session: null });
  const result = await api.fetchAdminCommunityOverview();

  assert.equal(result.code, 'UNAUTHENTICATED');
  assert.equal(calls.length, 0);
});

test('preserves administrator rejection code', async () => {
  const { api } = setup({
    status: 403,
    payload: { ok: false, code: 'ADMIN_ACCESS_DENIED' },
  });

  const result = await api.fetchAdminCommunityOverview();
  assert.equal(result.code, 'ADMIN_ACCESS_DENIED');
});

test('preserves public consent rejection code', async () => {
  const { api } = setup({
    status: 409,
    payload: { ok: false, code: 'PUBLIC_CONSENT_REQUIRED' },
  });

  const result = await api.publishAdminCommunityProfile(id);
  assert.equal(result.code, 'PUBLIC_CONSENT_REQUIRED');
});

test('network failure does not retry writes', async () => {
  const { api, calls } = setup({ networkFailure: true });
  const result = await api.createAdminCommunityProfile(input);

  assert.equal(result.code, 'COMMUNITY_ADMIN_REQUEST_FAILED');
  assert.equal(calls.length, 1);
});

test('invalid JSON is rejected', async () => {
  const { api } = setup({ invalidJson: true });
  const result = await api.fetchAdminCommunityOverview();

  assert.equal(result.code, 'COMMUNITY_ADMIN_INVALID_RESPONSE');
});

test('activation response must match requested state', async () => {
  const { api } = setup({
    payload: { ok: true, enabled: true },
  });

  const result = await api.setAdminCommunityActivation(false);
  assert.equal(result.code, 'COMMUNITY_ADMIN_INVALID_RESPONSE');
});
