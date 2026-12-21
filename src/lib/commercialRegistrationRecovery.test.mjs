import assert from 'node:assert/strict';
import test from 'node:test';
import { registrationAction, protectedRegistration, confirmedRegistration } from './commercialRegistrationRecovery.ts';
import { classifyCommercialSignupFailure } from './commercialSignupOutcome.ts';

const original = { request_id: 'same-id', account_type: 'retailer', business_name: 'Original', contact_email: 'operator@example.invalid', contact_phone: '123' };
const edited = { ...original, request_id: 'new-id-ignored', business_name: 'Edited operator', account_type: 'operator', contact_phone: '456' };

test('definite failure permits an edited retry and preserves request identity', () => {
  assert.equal(classifyCommercialSignupFailure(400), 'definite_failure');
  assert.equal(registrationAction('definite_failure', false), 'proceed');
  assert.deepEqual(protectedRegistration({ registration: original, state: 'definite_failure' }, edited), edited);
});

test('legacy and uncertain drafts require an explicit retry and preserve original data until confirmed', () => {
  for (const state of ['legacy', 'uncertain', 'in_progress']) {
    assert.equal(registrationAction(state, false), 'recover');
    assert.equal(registrationAction(state, true), 'proceed');
    assert.deepEqual(protectedRegistration({ registration: original, state }, edited), original);
    assert.deepEqual(confirmedRegistration({ registration: original, state }, edited), { ...edited, request_id: 'same-id' });
  }
  assert.equal(classifyCommercialSignupFailure(503), 'uncertain');
  assert.equal(classifyCommercialSignupFailure(undefined), 'uncertain');
});

test('verified-email pending signup retains its draft', () => {
  assert.equal(registrationAction('awaiting_verification', true), 'awaiting');
  assert.deepEqual(protectedRegistration({ registration: original, state: 'awaiting_verification' }, edited), original);
  assert.deepEqual(confirmedRegistration({ registration: original, state: 'awaiting_verification' }, edited), original);
});
