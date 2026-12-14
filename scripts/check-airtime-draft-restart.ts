import { canRestartAirtimeDraft } from '../src/lib/airtimeDraftRestart.ts';
import type { TopUpOrderRecord } from '../src/lib/topupOrders.ts';

const order = { id: 'existing', paymentStatus: 'unpaid', status: 'pending_payment' } as TopUpOrderRecord;
const base = { order: null, storedOrderId: null, paymentInFlight: false, submitting: false };
const cases: [string, boolean, Parameters<typeof canRestartAirtimeDraft>[0]][] = [
  ['form-only draft can restart', true, base],
  ['unpaid order remains protected', false, { ...base, order }],
  ['pending payment remains protected', false, { ...base, order: { ...order, paymentStatus: 'pending' } }],
  ['unknown payment status remains protected', false, { ...base, order: { ...order, paymentStatus: 'unknown' as TopUpOrderRecord['paymentStatus'] } }],
  ['paid order remains protected', false, { ...base, order: { ...order, paymentStatus: 'paid' } }],
  ['stored unresolved order remains protected', false, { ...base, storedOrderId: 'existing' }],
  ['in-flight payment remains protected', false, { ...base, paymentInFlight: true }],
  ['submitting draft remains protected', false, { ...base, submitting: true }],
];

for (const [name, expected, input] of cases) {
  if (canRestartAirtimeDraft(input) !== expected) throw new Error(name);
  console.log(`PASS ${name}`);
}
