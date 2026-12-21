import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './lotteryNumbers') {
      return nextResolve('./lotteryNumbers.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const { selectHomeLotteryResults } =
  await import('../src/lib/homeLotteryPreview.ts');

const date = '2026-12-21';

const valid = {
  date,
  state: 'Florida',
  draw: 'Midday',
  game: 'Pick 3',
  winningNumbers: ['0', '4', '7'],
  trustStatus: 'verified',
  verificationStatus: 'formally_verified',
  publishedAt: `${date}T18:00:00Z`,
};

test('accepts verified current-day results and preserves leading zeros', () => {
  assert.deepEqual(selectHomeLotteryResults([valid], date), [valid]);
});

test('accepts source-matched results', () => {
  const result = {
    ...valid,
    trustStatus: 'source_matched',
    verificationStatus: 'source_matched',
  };
  assert.deepEqual(selectHomeLotteryResults([result], date), [result]);
});

test('rejects ineligible results', () => {
  const invalid = [
    { ...valid, trustStatus: 'sample' },
    { ...valid, trustStatus: 'stale' },
    { ...valid, date: '2026-12-20' },
    { ...valid, publishedAt: null },
    { ...valid, publishedAt: 'invalid' },
    { ...valid, verificationStatus: null },
    { ...valid, winningNumbers: ['1', '2'] },
    { ...valid, winningNumbers: ['A', '2', '3'] },
  ];
  assert.deepEqual(selectHomeLotteryResults(invalid, date), []);
});

test('sorts newest published results first', () => {
  const newer = {
    ...valid,
    publishedAt: `${date}T19:00:00Z`,
  };
  assert.deepEqual(
    selectHomeLotteryResults([valid, newer], date),
    [newer, valid],
  );
});

test('returns no preview when results are unavailable', () => {
  assert.deepEqual(selectHomeLotteryResults([], date), []);
});
