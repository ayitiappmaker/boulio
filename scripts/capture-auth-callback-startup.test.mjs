import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/captureAuthCallback.ts', import.meta.url), 'utf8');
const moduleCode = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function loadWithWindow(window, callbackUrl = false) {
  const noted = [];
  const context = {
    window,
    exports: {},
    require: () => ({
      isAuthCallbackUrl: () => callbackUrl,
      hasAuthPayload: () => callbackUrl,
      noteAuthCallbackUrl: (url) => noted.push(url),
    }),
  };
  runInNewContext(moduleCode, context);
  return noted;
}

test('Android startup does not read href when window has no browser location', () => {
  assert.doesNotThrow(() => loadWithWindow({}));
});

test('web callback still captures payload and clears the URL before router startup', () => {
  const href = 'https://boulio.app/auth/callback?code=example';
  const replaced = [];
  const window = {
    location: { href, search: '?code=example', hash: '' },
    history: { state: null, replaceState: (...args) => replaced.push(args) },
  };
  assert.deepEqual(loadWithWindow(window, true), [href]);
  assert.deepEqual(replaced, [[null, '', '/auth/callback']]);
});

test('commercial web callback captures its token hash before router startup', () => {
  const href = 'https://app.boulio.app/auth/callback?token_hash=sample&type=email';
  const replaced = [];
  const window = {
    location: { href, search: '?token_hash=sample&type=email', hash: '' },
    history: { state: null, replaceState: (...args) => replaced.push(args) },
  };
  assert.deepEqual(loadWithWindow(window, true), [href]);
  assert.deepEqual(replaced, [[null, '', '/auth/callback']]);
});
