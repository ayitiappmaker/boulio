import test from 'node:test';
import assert from 'node:assert/strict';
import { createActivityTracker, createIdentityEventTracker } from '../src/lib/betaAnalyticsPolicy.ts';

test('launch is emitted once per process and foreground only after a real return', () => {
  const activity = createActivityTracker();
  assert.equal(activity.launch(), true);
  assert.equal(activity.launch(), false);
  assert.equal(activity.change('active', 100_000), false);
  assert.equal(activity.change('background', 100_000), false);
  assert.equal(activity.change('active', 100_001), true);
  assert.equal(activity.change('active', 100_002), false);
  activity.change('inactive', 100_003);
  assert.equal(activity.change('active', 100_004), false);
  activity.change('background', 131_000);
  assert.equal(activity.change('active', 131_001), true);
});

test('registration and verification trackers deduplicate by internal user ID', () => {
  const registered = createIdentityEventTracker();
  const verified = createIdentityEventTracker();
  assert.equal(registered('user-1'), true);
  assert.equal(registered('user-1'), false);
  assert.equal(verified('user-1'), true);
  assert.equal(verified('user-1'), false);
  assert.equal(registered(''), false);
});
