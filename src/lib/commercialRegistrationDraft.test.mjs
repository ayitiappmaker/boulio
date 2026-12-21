import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { protectedRegistration, confirmedRegistration } from './commercialRegistrationRecovery.ts';

const source = readFileSync(new URL('./commercialRegistrationDraft.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function setup() {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
  const exports = {};
  runInNewContext(code, { exports, require: () => ({ platformStorage: storage }), Date, JSON, encodeURIComponent, Number });
  return { api: exports, values };
}

const registration = (email, type = 'operator') => ({ request_id: 'same-id', account_type: type, business_name: 'Business', contact_email: email, contact_phone: '123' });

test('legacy draft stays recoverable and is not deleted during a different-email signup', async () => {
  const { api, values } = setup();
  const legacy = registration('first@example.invalid');
  values.set('boulio.commercial.registration.v1', JSON.stringify({ email: 'first@example.invalid', registration: legacy, createdAt: Date.now() - 2 * 86400000 }));
  assert.equal((await api.getRegistrationDraftRecord('FIRST@example.invalid')).state, 'legacy');
  assert.equal(await api.getRegistrationDraftRecord('second@example.invalid'), null);
  await api.saveRegistrationDraft('second@example.invalid', registration('second@example.invalid'), 'definite_failure');
  assert.equal((await api.getRegistrationDraftRecord('first@example.invalid')).state, 'legacy');
  assert.equal((await api.getRegistrationDraftRecord('second@example.invalid')).state, 'definite_failure');
  await api.clearRegistrationDraft('second@example.invalid');
  assert.equal((await api.getRegistrationDraftRecord('first@example.invalid')).state, 'legacy');
});

test('successful signup draft survives until its own verified account completes', async () => {
  const { api } = setup();
  const draft = registration('owner@example.invalid', 'retailer');
  await api.saveRegistrationDraft('owner@example.invalid', draft, 'awaiting_verification');
  assert.equal((await api.getRegistrationDraftRecord('owner@example.invalid')).state, 'awaiting_verification');
  await api.clearRegistrationDraft('owner@example.invalid');
  assert.equal(await api.getRegistrationDraftRecord('owner@example.invalid'), null);
});

test('edited operator retry keeps uncertain data intact, then verified login sees confirmed edits once', async () => {
  const { api } = setup();
  const email = 'operator@example.invalid';
  const original = registration(email, 'retailer');
  const edited = { ...original, business_name: 'Updated operator', account_type: 'operator', contact_phone: '456' };
  await api.saveRegistrationDraft(email, original, 'uncertain');
  const uncertain = await api.getRegistrationDraftRecord(email);
  await api.saveRegistrationDraft(email, protectedRegistration(uncertain, edited), 'in_progress');
  assert.equal((await api.getRegistrationDraft(email)).business_name, 'Business');
  await api.saveRegistrationDraft(email, confirmedRegistration(uncertain, edited), 'awaiting_verification');
  const forVerifiedLogin = await api.getRegistrationDraft(email);
  assert.equal(forVerifiedLogin.business_name, 'Updated operator');
  assert.equal(forVerifiedLogin.account_type, 'operator');
  assert.equal(forVerifiedLogin.contact_phone, '456');
  assert.equal(forVerifiedLogin.request_id, original.request_id);
  await api.clearRegistrationDraft(email);
  assert.equal(await api.getRegistrationDraft(email), null);
});
