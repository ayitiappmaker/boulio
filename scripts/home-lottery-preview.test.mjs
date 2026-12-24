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

const { selectHomeLotteryResults, selectLatestHomeLotteryDraw } =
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


const pick4 = {
  ...valid,
  game: 'Pick 4',
  winningNumbers: ['0', '1', '9', '3'],
};

test('groups matching Pick 3 and Pick 4 results', () => {
  assert.deepEqual(
    selectLatestHomeLotteryDraw([pick4, valid], date),
    [valid, pick4],
  );
});

test('never combines results from different states', () => {
  const other = { ...pick4, state: 'New York' };
  assert.deepEqual(
    selectLatestHomeLotteryDraw([valid, other], date),
    [valid],
  );
});

test('never combines different draw sessions', () => {
  const other = { ...pick4, draw: 'Evening' };
  assert.deepEqual(
    selectLatestHomeLotteryDraw([valid, other], date),
    [valid],
  );
});

test('selects the latest published eligible group', () => {
  const newer = {
    ...pick4,
    state: 'Georgia',
    draw: 'Evening',
    publishedAt: `${date}T23:00:00Z`,
  };
  assert.deepEqual(
    selectLatestHomeLotteryDraw([valid, pick4, newer], date),
    [newer],
  );
});

test('selects the newest eligible record per game', () => {
  const newer = {
    ...valid,
    winningNumbers: ['0', '8', '2'],
    publishedAt: `${date}T19:00:00Z`,
  };
  assert.deepEqual(
    selectLatestHomeLotteryDraw([valid, pick4, newer], date),
    [newer, pick4],
  );
});

test('excludes unverified companion results', () => {
  const unverified = { ...pick4, trustStatus: 'sample' };
  assert.deepEqual(
    selectLatestHomeLotteryDraw([valid, unverified], date),
    [valid],
  );
});

test('returns no group when results are unavailable', () => {
  assert.deepEqual(
    selectLatestHomeLotteryDraw([], date),
    [],
  );
});


test('accepts source-matched results without publication timestamps', () => {
  const result = {
    ...valid,
    trustStatus: 'source_matched',
    verificationStatus: 'source_matched',
    publishedAt: null,
  };
  assert.deepEqual(selectHomeLotteryResults([result], date), [result]);
});

test('uses draw session order when timestamps are absent', () => {
  const midday = { ...valid, publishedAt: null };
  const evening = { ...midday, draw: 'Evening' };
  assert.deepEqual(
    selectLatestHomeLotteryDraw([midday, evening], date),
    [evening],
  );
});

test('groups source-matched results without timestamps', () => {
  const three = {
    ...valid,
    trustStatus: 'source_matched',
    verificationStatus: 'source_matched',
    publishedAt: null,
  };
  const four = {
    ...three,
    game: 'Pick 4',
    winningNumbers: ['0', '1', '9', '3'],
  };
  assert.deepEqual(
    selectLatestHomeLotteryDraw([three, four], date),
    [three, four],
  );
});
