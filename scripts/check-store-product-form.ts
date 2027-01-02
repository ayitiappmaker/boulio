import assert from 'node:assert/strict';
import { parseStoreProductForm } from '../src/lib/storeProductForm.ts';

const valid = { name: ' Rice ', description: 'Fresh', category: 'Food', price: '2.75', quantity: '4', image: 'https://example.invalid/rice.png' };
assert.deepEqual(parseStoreProductForm(valid), { name: 'Rice', description: 'Fresh', category: 'Food', price_cents: 275, stock_quantity: 4, image_url: valid.image });
for (const patch of [{ price: '0' }, { price: '-1' }, { price: '1.234' }, { price: 'abc' }, { quantity: '-1' }, { quantity: '1.5' }, { image: 'http://example.invalid/x' }, { name: ' ' }, { category: '' }]) {
  assert.equal(parseStoreProductForm({ ...valid, ...patch }), null);
}
assert.equal(parseStoreProductForm({ ...valid, image: '', quantity: '0' })?.stock_quantity, 0);
console.log('BS02 product form: 11/11 passed');
