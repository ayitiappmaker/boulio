import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('../app/business/register.tsx', import.meta.url), 'utf8')
  .replace('const handleSubmit = async (explicitRetry = false) => {', 'globalThis.submit = async (explicitRetry = false) => {');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
function loadTs(path) {
  const output = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const context = { exports: {} };
  vm.runInNewContext(output, context);
  return context.exports;
}
const diagnostics = loadTs('./commercialRegistrationDiagnostics.ts');
const recovery = loadTs('./commercialRegistrationRecovery.ts');
const submissionGate = loadTs('./loginSubmissionGate.ts');

async function run({ failure, retry = false, draftState = 'legacy', sessionEmail = null } = {}) {
  const states = [];
  let cursor = 0;
  const calls = { signup: 0, saved: [], register: 0 };
  const copy = {
    requiredFields: 'required', passwordTooShort: 'short', passwordMismatch: 'mismatch',
    unfinishedRegistrationRecovery: 'recover', signupFailedRetry: 'generic', signupUncertain: 'uncertain',
    registrationDiagnostic: Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`REG-0${i + 1}`, `message ${i + 1}`])),
  };
  const draft = { state: draftState, registration: { request_id: 'synthetic-id', account_type: 'operator', business_name: 'Old', contact_email: 'operator@example.test', contact_phone: '5550000' } };
  const fail = stage => { if (failure === stage) throw Error('PRIVATE_PROVIDER_ERROR'); };
  const stub = () => null;
  const modules = {
    react: { useRef: initial => ({ current: initial }), useState(initial) { const id = cursor++; if (!(id in states)) states[id] = initial; return [states[id], value => { states[id] = typeof value === 'function' ? value(states[id]) : value; }]; } },
    'react/jsx-runtime': { jsx: stub, jsxs: stub },
    'react-native': { View: stub, Text: stub, TextInput: stub, Pressable: stub, Linking: {}, Platform: { OS: 'web' }, StyleSheet: { create: x => x } },
    'expo-router': { useRouter: () => ({ replace: stub }) },
    'expo-symbols': { SymbolView: stub },
    '@/components/business/businessTheme': { BusinessColors: {}, BusinessFonts: {}, BusinessStyles: {} },
    '@/lib/commercialI18n': { useCommercialCopy: () => copy },
    '@/components/business/BusinessLayout': { BusinessLayout: stub },
    '@/components/PrimaryButton': { PrimaryButton: stub },
    '@/constants/theme': { Radius: {}, Spacing: {} },
    '@/lib/auth': {
      getCurrentSession: async () => { fail('session'); return sessionEmail ? { user: { email: sessionEmail } } : null; },
      signUpWithEmailPassword: async () => { calls.signup++; fail('signup'); return null; },
      resendSignupConfirmation: stub,
    },
    '@/lib/passwordPolicy': { isPasswordLongEnough: value => value.length >= 12 },
    '@/lib/commercialSignupOutcome': { CommercialSignupError: class extends Error {} },
    '@/lib/commercialRegistrationDiagnostics': diagnostics,
    '@/lib/commercialRegistrationRecovery': recovery,
    '@/lib/loginSubmissionGate': submissionGate,
    '@/lib/commercial': {
      createRegistrationRequestId: () => { fail('id'); return 'new-id'; },
      registerCommercialAccount: async () => { calls.register++; },
    },
    '@/lib/commercialRegistrationDraft': {
      getRegistrationDraftRecord: async () => { fail('read'); return draftState ? draft : null; },
      saveRegistrationDraft: async (_email, registration, state) => { fail(state === 'in_progress' ? 'write' : 'outcome'); calls.saved.push({ registration, state }); },
      clearRegistrationDraft: stub,
    },
  };
  const context = { exports: {}, require: name => { assert.ok(modules[name], name); return modules[name]; }, globalThis: {} };
  vm.runInNewContext(compiled, context);
  context.exports.default();
  states[0] = 'operator'; states[1] = 'Updated operator'; states[2] = 'operator@example.test'; states[3] = '5551111'; states[4] = 'abcdefghijkl'; states[5] = 'abcdefghijkl';
  cursor = 0;
  context.exports.default();
  await context.globalThis.submit(retry);
  return { error: states[9], retryAvailable: states[13], calls };
}

test('legacy draft offers recovery; explicit retry reaches signup once and preserves request ID', async () => {
  const first = await run();
  assert.equal(first.error, 'recover'); assert.equal(first.calls.signup, 0);
  const second = await run({ retry: true });
  assert.equal(second.calls.signup, 1);
  assert.equal(second.calls.saved.at(-1).registration.request_id, 'synthetic-id');
  assert.equal(second.calls.saved.at(-1).registration.business_name, 'Updated operator');
});

test('each known failure has a safe diagnostic and expected signup count', async () => {
  for (const [failure, code, draftState, expectedSignup] of [
    ['session', 'REG-01', 'legacy', 0], ['read', 'REG-03', 'legacy', 0],
    ['write', 'REG-04', 'legacy', 0], ['id', 'REG-05', null, 0],
    ['signup', 'REG-06', 'legacy', 1], ['outcome', 'REG-07', 'legacy', 1],
  ]) {
    const result = await run({ failure, retry: true, draftState });
    assert.equal(result.error, `message ${Number(code.slice(-1))} (${code})`, failure);
    assert.equal(result.calls.signup, expectedSignup, failure);
    assert.ok(!JSON.stringify(result).includes('PRIVATE_PROVIDER_ERROR'));
    assert.ok(!result.error.includes('operator@example.test'));
  }
});

test('different-email session cannot sign up or register a business', async () => {
  const result = await run({ sessionEmail: 'different@example.test' });
  assert.equal(result.error, 'message 2 (REG-02)');
  assert.equal(result.calls.signup, 0); assert.equal(result.calls.register, 0);
});

test('successful signup still awaits verification without commercial account creation', async () => {
  const result = await run({ retry: true });
  assert.equal(result.error, ''); assert.equal(result.calls.signup, 1);
  assert.equal(result.calls.saved.at(-1).state, 'awaiting_verification');
  assert.equal(result.calls.register, 0);
});
