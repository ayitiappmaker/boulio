import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const env = {SUPABASE_URL: 'http://sandbox.invalid', SUPABASE_SERVICE_ROLE_KEY: 'server-only',
  FULFILLMENT_ADMIN_EMAILS: 'admin@example.test', FULFILLMENT_ADMIN_USER_IDS: ''};
const profiles = new Map();
const consents = new Map();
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
  throw Error('Unexpected path');
};
const source = fs.readFileSync(new URL('./index.ts', import.meta.url), 'utf8').replace('if ((import.meta as ImportMeta & {main?: boolean}).main) Deno.serve(handle);', '');
const js = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const context = {exports: {}, Deno: {env: {get: k => env[k]}}, fetch: fetchMock, Response, Request, URL, AbortSignal, console};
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
