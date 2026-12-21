import assert from 'node:assert/strict';
import test from 'node:test';
import { validateBusinessProfile } from './commercialBusinessProfileValidation.ts';

test('normalizes profile edits without changing the login identity', () => {
  assert.deepEqual(validateBusinessProfile({ business_name: '  Shop  ', contact_email: '  SALES@EXAMPLE.COM  ', contact_phone: '  +50912345678  ' }), {
    business_name: 'Shop', contact_email: 'sales@example.com', contact_phone: '+50912345678',
  });
});

test('rejects invalid names, emails and oversized phones', () => {
  for (const invalid of [
    { business_name: ' ', contact_email: 'a@example.com', contact_phone: null },
    { business_name: 'Shop', contact_email: 'invalid', contact_phone: null },
    { business_name: 'Shop', contact_email: 'a@example.com', contact_phone: '1'.repeat(41) },
  ]) assert.throws(() => validateBusinessProfile(invalid), /INVALID_BUSINESS_PROFILE/);
});
