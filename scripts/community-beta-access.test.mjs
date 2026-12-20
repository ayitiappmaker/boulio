import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { acceptCommunityAvailability } from '../src/lib/communityBetaPolicy.ts';

test('Community requires explicit server activation and fails closed', () => {
  assert.equal(acceptCommunityAvailability(true, null), true);
  assert.equal(acceptCommunityAvailability(false, null), false);
  assert.equal(acceptCommunityAvailability(undefined, null), false);
  assert.equal(acceptCommunityAvailability(null, null), false);
  assert.equal(acceptCommunityAvailability('true', null), false);
  assert.equal(acceptCommunityAvailability(1, null), false);
  assert.equal(acceptCommunityAvailability(true, { message: 'unavailable' }), false);
});

test('Community access does not require consumer authentication or beta enrollment', () => {
  const source = readFileSync(
    new URL('../src/lib/communityAccess.ts', import.meta.url),
    'utf8'
  );

  assert.match(source, /community_is_enabled/);
  assert.doesNotMatch(source, /getCurrentSession/);
  assert.doesNotMatch(source, /community_beta_eligible/);
  assert.doesNotMatch(source, /EXPO_PUBLIC_COMMUNITY_BETA_ENABLED/);
  assert.doesNotMatch(source, /Updates\.channel/);
});

test('all Community analytics events carry no contact or provider properties', () => {
  const analytics = readFileSync(new URL('../src/lib/analytics.ts', import.meta.url), 'utf8');
  const required = ['community_viewed', 'community_profile_viewed', 'community_call_clicked',
    'community_whatsapp_clicked', 'community_website_clicked', 'community_share_clicked'];
  const ast = ts.createSourceFile('analytics.ts', analytics, ts.ScriptTarget.Latest, true);
  const declared = new Set();
  function visit(node) {
    if (ts.isPropertySignature(node) && ts.isIdentifier(node.name) && node.name.text.startsWith('community_')) {
      assert.equal(node.type?.kind, ts.SyntaxKind.UndefinedKeyword, `${node.name.text} must not accept properties`);
      declared.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.deepEqual([...declared].sort(), required.sort());
  for (const file of ['../src/app/_layout.tsx', '../src/app/community/[id].tsx']) {
    const code = readFileSync(new URL(file, import.meta.url), 'utf8');
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    function inspect(node) {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'trackAnalyticsEvent' &&
        node.arguments[0]?.getText(source).includes('community_')) {
        assert.equal(node.arguments.length, 1, 'Community events must not include payloads');
      }
      ts.forEachChild(node, inspect);
    }
    inspect(source);
  }
});
