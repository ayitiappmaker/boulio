import { strict as assert } from 'node:assert';
import { isAutomationAuthorized, parseGeneralCutoff } from '../supabase/functions/_shared/automationAuthorization.ts';
import { buildDueBetaIntentQuery } from '../supabase/functions/_shared/autoFulfillment.ts';
import { buildDueBetaReconcileOrderQuery, reconcileEligibility } from '../supabase/functions/_shared/autoReconcile.ts';

const id = '11111111-1111-4111-8111-111111111111';
const cutoff = '2026-12-14T12:00:00Z';
const newOrder = { created_at: cutoff, paid_at: '2026-12-14T12:00:01Z' };
const authorized = (mode: string | null, order = newOrder, allowlist = '') =>
  isAutomationAuthorized({ mode, orderId: id, order, allowlist, cutoff });

assert.equal(parseGeneralCutoff('2026-02-30T12:00:00Z'), null);
assert.equal(authorized(null), false);
assert.equal(authorized('allowlist', newOrder, id), true);
assert.equal(authorized('allowlist', newOrder), false);
assert.equal(authorized('general'), true);
assert.equal(authorized('general', { created_at: '2026-12-14T11:59:59Z', paid_at: newOrder.paid_at }), false);
assert.equal(authorized('general', { created_at: cutoff, paid_at: '2026-12-14T11:59:59Z' }), false);
assert.equal(isAutomationAuthorized({ mode: 'general', orderId: id, order: newOrder, allowlist: '', cutoff: null }), false);
assert.equal(authorized('unknown'), false);

const intents = buildDueBetaIntentQuery({ mode: 'general', cutoff, betaAllowlist: '' });
assert.equal(intents.ok, true);
if (intents.ok) assert.match(intents.path, /created_at=gte/);
assert.equal(buildDueBetaIntentQuery({ mode: 'general', cutoff: null, betaAllowlist: '' }).ok, false);
const reconcile = buildDueBetaReconcileOrderQuery({ mode: 'general', cutoff, betaAllowlist: '' });
assert.equal(reconcile.ok, true);
if (reconcile.ok) {
  assert.match(reconcile.path, /created_at=gte/);
  assert.match(reconcile.path, /paid_at=gte/);
}
assert.equal(buildDueBetaReconcileOrderQuery({ mode: 'general', cutoff: null, betaAllowlist: '' }).ok, false);
assert.equal(reconcileEligibility({ payment_status: 'unpaid', status: 'processing', supplier_status: 'pending', supplier_reference: 'ref' }).eligible, false);
assert.equal(reconcileEligibility({ payment_status: 'paid', status: 'abandoned', supplier_status: 'pending', supplier_reference: 'ref' }).eligible, false);
console.log('PASS general automation cutoff, allowlist, query, and payment-state boundaries');
