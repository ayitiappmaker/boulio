import assert from 'node:assert/strict';
import test from 'node:test';
import { createLoginSubmissionGate } from './loginSubmissionGate.ts';

test('rapid Enter and button submission attempts share one in-flight request', async () => {
  const gate = createLoginSubmissionGate();
  let requests = 0;
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const submit = async () => {
    if (!gate.enter()) return;
    try { requests += 1; await pending; } finally { gate.leave(); }
  };
  const first = submit();
  await submit();
  await submit();
  assert.equal(requests, 1);
  finish();
  await first;
  await submit();
  assert.equal(requests, 2);
});
