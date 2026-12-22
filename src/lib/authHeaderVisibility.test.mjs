import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAuthenticationScreenPath } from './authHeaderVisibility.ts';

test('authentication screens hide the account icon, including registration choice', () => {
  for (const path of ['/login', '/register-choice', '/business/login', '/business/register']) {
    assert.equal(isAuthenticationScreenPath(path), true, path);
  }
  assert.equal(isAuthenticationScreenPath('/login/'), true);
});

test('application screens retain account navigation', () => {
  for (const path of ['/', '/account', '/business', '/community', '/topup']) {
    assert.equal(isAuthenticationScreenPath(path), false, path);
  }
});
