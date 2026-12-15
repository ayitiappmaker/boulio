import test from 'node:test';
import assert from 'node:assert/strict';
import { handleResultsRequest } from './kontakResultsHandler.mjs';
import { normalizeComponent } from './kontakResultsPolicy.mjs';

const date = '2026-12-12';
const config = { enabled: 'true', authorizedStates: 'FL,NY,GA,NJ,TN,TX', baseUrl: 'https://kontak.example', token: 'a'.repeat(32) };
const request = (day = date) => new Request(`https://boulio.example/functions/v1/kontak-lottery-results?date=${day}`);
const component = (state, game, draw_session, winning_digits, extra = {}) => ({
  state, game, draw_date: date, draw_session, winning_digits,
  source_attribution: 'https://lottery.example/results', verification_status: 'source_matched',
  verified_at: null, correction_version: null, ...extra,
});
const page = (results, next_page = null) => new Response(JSON.stringify({ results, next_page }), {
  status: 200, headers: { 'content-type': 'application/json' },
});
const body = async (response) => response.json();

test('disabled uses no upstream requests', async () => {
  const result = await handleResultsRequest(request(), { ...config, enabled: 'false' }, () => { throw Error('called'); });
  assert.equal(result.status, 200);
  assert.deepEqual(await body(result), { mode: 'disabled' });
});

test('empty state authorization keeps the existing database path active', async () => {
  const result = await handleResultsRequest(request(), { ...config, authorizedStates: '' }, () => { throw Error('called'); });
  assert.deepEqual(await body(result), { mode: 'disabled' });
});

test('server returns only explicitly authorized states and rejects invalid configuration', async () => {
  const rows = [component('FL', 'pick3', 'midday', '007'), component('NY', 'pick4', 'evening', '0012'),
    component('GA', 'pick3', 'night', '023'), component('NJ', 'pick4', 'midday', '0004'),
    component('TN', 'pick3', 'morning', '005'), component('TX', 'pick4', 'night', '0098')];
  const requested = [];
  const result = await handleResultsRequest(request(), { ...config, authorizedStates: 'NJ,TN,TX' }, async (url) => {
    requested.push(url.searchParams.get('state'));
    return page(rows.filter((row) => row.state === url.searchParams.get('state')));
  });
  const data = await body(result);
  assert.deepEqual(requested, ['NJ', 'TN', 'TX']);
  assert.deepEqual(data.states, ['New Jersey', 'Tennessee', 'Texas']);
  assert.deepEqual(data.results.map((item) => item.state), data.states);
  assert.equal(data.results[0].winningNumbers.join(''), '0004');
  for (const authorizedStates of ['GA,XX', 'FL,', 'ga']) {
    const bad = await handleResultsRequest(request(), { ...config, authorizedStates }, () => { throw Error('called'); });
    assert.equal(bad.status, 503);
  }
});

test('six states, supported sessions, leading zeros and independent games', async () => {
  const rows = [
    component('FL', 'pick3', 'midday', '007'), component('NY', 'pick4', 'evening', '0012'),
    component('GA', 'pick3', 'night', '023'), component('NJ', 'pick4', 'midday', '0004'),
    component('TN', 'pick3', 'morning', '005'), component('TX', 'pick4', 'night', '0098'),
    component('FL', 'pick4', 'midday', '0007', { verification_status: 'formally_verified', verified_at: '2026-12-12T18:00:00Z' }),
  ];
  const response = await handleResultsRequest(request(), config, async (url, init) => {
    assert.equal(init.redirect, 'manual');
    assert.equal(init.headers.Authorization, `Bearer ${config.token}`);
    assert.equal(url.searchParams.get('from'), date);
    assert.equal(url.searchParams.get('to'), date);
    assert.equal(url.searchParams.has('state'), true);
    return page(rows.filter((row) => row.state === url.searchParams.get('state')));
  });
  assert.equal(response.status, 200);
  const data = await body(response);
  assert.equal(data.results.length, 7);
  assert.deepEqual(data.states, ['Florida', 'New York', 'Georgia', 'New Jersey', 'Tennessee', 'Texas']);
  const floridaThree = data.results.find((row) => row.state === 'Florida' && row.game === 'Pick 3');
  const floridaFour = data.results.find((row) => row.state === 'Florida' && row.game === 'Pick 4');
  const georgia = data.results.find((row) => row.state === 'Georgia');
  assert.deepEqual(floridaThree.winningNumbers, ['0', '0', '7']);
  assert.equal(floridaThree.trustStatus, 'source_matched');
  assert.equal(floridaFour.trustStatus, 'verified');
  assert.equal(floridaFour.verificationStatus, 'formally_verified');
  assert.notEqual(floridaThree.id, floridaFour.id);
  assert.equal(georgia.draw, 'Night');
  assert.equal(georgia.date, date);
  assert.equal(georgia.source, 'https://lottery.example/results');
});

test('pagination deduplicates identical entries and exposes newly refreshed results', async () => {
  let calls = 0;
  const fetcher = async (url) => {
    calls++;
    assert.equal(url.searchParams.get('state'), 'FL');
    return url.searchParams.get('page') === '1'
      ? page([component('FL', 'pick3', 'midday', '007')], 2)
      : page([component('FL', 'pick3', 'midday', '007'), component('FL', 'pick4', 'midday', '0007')]);
  };
  const onlyFlorida = { ...config, authorizedStates: 'FL' };
  const first = await body(await handleResultsRequest(request(), onlyFlorida, fetcher));
  const second = await body(await handleResultsRequest(request(), onlyFlorida, fetcher));
  assert.equal(calls, 4);
  assert.equal(first.results.length, 2);
  assert.deepEqual(first, second);
});

test('conflicts, incomplete pages, redirects and API errors fail closed', async () => {
  for (const fetcher of [
    async (url) => url.searchParams.get('page') === '1' ? page([component('FL', 'pick3', 'midday', '007')], 2) : page([component('FL', 'pick3', 'midday', '008')]),
    async () => page([component('FL', 'pick3', 'midday', '007')], 3),
    async () => new Response(null, { status: 302, headers: { location: 'https://other.example' } }),
    async () => new Response('failure', { status: 500 }),
    async () => { throw Error('network'); },
  ]) {
    const response = await handleResultsRequest(request(), { ...config, authorizedStates: 'FL' }, fetcher);
    assert.equal(response.status, 503);
    assert.deepEqual(await body(response), { mode: 'unavailable' });
  }
});

test('a state-filtered response containing a different state fails closed', async () => {
  const response = await handleResultsRequest(request(), { ...config, authorizedStates: 'NJ' }, async (url) => {
    assert.equal(url.searchParams.get('state'), 'NJ');
    return page([component('FL', 'pick3', 'midday', '007')]);
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await body(response), { mode: 'unavailable' });
});

test('an unavailable later state never returns earlier state results', async () => {
  const response = await handleResultsRequest(request(), { ...config, authorizedStates: 'FL,NY' }, async (url) =>
    url.searchParams.get('state') === 'FL'
      ? page([component('FL', 'pick3', 'midday', '007')])
      : new Response('unavailable', { status: 503 }));
  assert.equal(response.status, 503);
  assert.deepEqual(await body(response), { mode: 'unavailable' });
});

test('empty eligible response stays empty and dates are bounded', async () => {
  const empty = await body(await handleResultsRequest(request(), config, async () => page([])));
  assert.deepEqual(empty.results, []);
  const future = await handleResultsRequest(request('2030-01-01'), config, async () => { throw Error('called'); }, () => new Date('2026-12-13T00:00:00Z'));
  assert.equal(future.status, 400);
});

test('invalid digits, source, date, Sunday schedule and verification metadata are rejected', () => {
  for (const row of [
    component('FL', 'pick3', 'midday', '07'),
    component('FL', 'pick3', 'midday', '007', { source_attribution: 'http://lottery.example' }),
    component('FL', 'pick3', 'midday', '007', { draw_date: '2026-12-11' }),
    component('FL', 'pick3', 'midday', '007', { verification_status: 'formally_verified', verified_at: null }),
    component('FL', 'pick3', 'midday', '007', { verification_status: 'source_matched', verified_at: '2026-12-12T18:00:00Z' }),
  ]) assert.throws(() => normalizeComponent(row, date));
  assert.throws(() => normalizeComponent(component('TX', 'pick3', 'morning', '007', { draw_date: '2026-12-13' }), '2026-12-13'));
  assert.throws(() => normalizeComponent(component('TN', 'pick3', 'midday', '007', { draw_date: '2026-12-13' }), '2026-12-13'));
});
