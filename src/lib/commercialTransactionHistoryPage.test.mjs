import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTransactionHistoryPage } from './commercialTransactionHistoryPage.ts';

const row = (n) => ({
  transaction_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 30 - n)).toISOString(),
  carrier: 'Digicel',
  product_name: 'Recharge',
  recipient_phone_masked: '+509******78',
  selling_cents: 120,
  status: 'completed',
});

test('empty history has no next page', () => {
  assert.deepEqual(parseTransactionHistoryPage([]), { items: [], nextCursor: null });
});

test('history trims the lookahead row and uses the last visible row as cursor', () => {
  const result = parseTransactionHistoryPage(Array.from({ length: 21 }, (_, n) => row(n)));
  assert.equal(result.items.length, 20);
  assert.deepEqual(result.nextCursor, { createdAt: row(19).created_at, id: row(19).transaction_id });
});

test('rejects unmasked recipients', () => {
  assert.throws(() => parseTransactionHistoryPage([{ ...row(1), recipient_phone_masked: '+50912345678' }]));
});
