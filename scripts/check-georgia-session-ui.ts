import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { getDrawsForState } from '../src/lib/lotterySessions.ts';

assert.deepEqual(getDrawsForState('Georgia'), ['Midday', 'Evening', 'Night']);
assert.deepEqual(getDrawsForState('Florida'), ['Midday', 'Evening']);
assert.deepEqual(getDrawsForState('New York'), ['Midday', 'Evening']);
assert.deepEqual(getDrawsForState('Tennessee'), ['Midday', 'Evening']);

const screen = readFileSync('src/app/results.tsx', 'utf8');
const card = readFileSync('src/components/ResultCard.tsx', 'utf8');
const data = readFileSync('src/lib/publicData.ts', 'utf8');
const i18n = readFileSync('src/lib/i18n.ts', 'utf8');
assert.ok(screen.includes('getDrawsForState(state).map'));
assert.ok(screen.includes("draw === 'Evening' ? 1 : 2"));
assert.ok(screen.includes("draw === 'Night' ? t('nightSession')"));
assert.ok(card.includes("firstResult.draw === 'Night' ? t('nightSession')"));
assert.ok(data.includes('getDrawsForState(result.state).includes(result.draw)'));
assert.equal(i18n.split('nightSession:').length, 6);
console.log('Georgia Night session UI checks passed');
