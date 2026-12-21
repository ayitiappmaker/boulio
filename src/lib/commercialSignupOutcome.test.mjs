import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('./auth.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function setup(signUp) {
  const calls = [];
  const supabase = { auth: { signUp: async (request) => { calls.push(request); return signUp(request); } } };
  class CommercialSignupError extends Error { constructor(outcome) { super('COMMERCIAL_SIGNUP_UNAVAILABLE'); this.outcome = outcome; } }
  const exports = {};
  const require = (path) => {
    if (path === 'react-native') return { Platform: { OS: 'web' } };
    if (path.includes('supabase')) return { supabase, isSupabaseConfigured: true };
    if (path.includes('authCallbackUrl')) return { selectAuthRedirectUrl: (_url, _origin, flow) => flow === 'commercial' ? 'https://app.boulio.app/auth/callback' : 'https://boulio.app/auth/callback' };
    if (path.includes('expoPublicEnv')) return { readExpoPublicEnv: () => '' };
    if (path.includes('passwordPolicy')) return { isPasswordLongEnough: () => true, isPasswordTooShortMessage: () => false };
    if (path.includes('commercialSignupOutcome')) return { CommercialSignupError, classifyCommercialSignupFailure: (status) => status === 400 || status === 422 ? 'definite_failure' : 'uncertain' };
    if (path.includes('customerSession')) return { isEmailConfirmedSession: () => true };
    if (path.includes('analytics')) return { trackAccountRegistered: () => {}, trackAccountVerified: () => {} };
    return {};
  };
  runInNewContext(code, { exports, require, window: { location: { origin: 'https://app.boulio.app' } } });
  return { api: exports, calls };
}

test('commercial definite rejection allows a fresh signup request with the business callback', async () => {
  let attempt = 0;
  const { api, calls } = setup(() => ++attempt === 1
    ? { data: {}, error: { status: 400, message: '{}' } }
    : { data: { user: { id: 'new-user', identities: [{}] }, session: null }, error: null });
  await assert.rejects(api.signUpWithEmailPassword('owner@example.invalid', 'valid-password', 'commercial'), error => error.outcome === 'definite_failure');
  assert.equal(await api.signUpWithEmailPassword('owner@example.invalid', 'valid-password', 'commercial'), null);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.emailRedirectTo, 'https://app.boulio.app/auth/callback');
});

test('uncertain outcomes never claim a successful signup', async () => {
  const network = setup(() => { throw new Error('network'); });
  await assert.rejects(network.api.signUpWithEmailPassword('owner@example.invalid', 'valid-password', 'commercial'), error => error.outcome === 'uncertain');
  const obfuscated = setup(() => ({ data: { user: { id: 'hidden', identities: [] }, session: null }, error: null }));
  await assert.rejects(obfuscated.api.signUpWithEmailPassword('owner@example.invalid', 'valid-password', 'commercial'), error => error.outcome === 'uncertain');
});

test('consumer signup keeps its callback and provider error behavior', async () => {
  const { api, calls } = setup(() => ({ data: {}, error: { status: 400, message: 'consumer error' } }));
  await assert.rejects(api.signUpWithEmailPassword('consumer@example.invalid', 'valid-password'), /consumer error/);
  assert.equal(calls[0].options.emailRedirectTo, 'https://boulio.app/auth/callback');
});
