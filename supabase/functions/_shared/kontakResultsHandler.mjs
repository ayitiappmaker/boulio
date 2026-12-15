import { appendPage, MAX_PAGES, parseAuthorizedStates, STATES, validRequestDate } from './kontakResultsPolicy.mjs';

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};
const MAX_PAGE_BYTES = 128_000;
const TOTAL_TIMEOUT_MS = 20_000;
const PAGE_TIMEOUT_MS = 6_000;

function json(status, value) {
  return new Response(JSON.stringify(value), { status, headers: HEADERS });
}

function origin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch { return null; }
}

async function readPage(response) {
  const size = Number(response.headers.get('content-length'));
  if (Number.isFinite(size) && size > MAX_PAGE_BYTES) throw new Error('oversized page');
  if (!response.body) throw new Error('empty page body');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_PAGE_BYTES) throw new Error('oversized page');
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function handleResultsRequest(request, config, fetchImpl = fetch, now = () => new Date()) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
  if (request.method !== 'GET') return json(405, { mode: 'unavailable' });
  if (config.enabled !== 'true') return json(200, { mode: 'disabled' });
  const authorized = parseAuthorizedStates(config.authorizedStates);
  if (authorized === null) return json(503, { mode: 'unavailable' });
  if (authorized.size === 0) return json(200, { mode: 'disabled' });
  const url = new URL(request.url);
  const params = url.searchParams;
  const date = params.get('date');
  const today = now().toISOString().slice(0, 10);
  if (params.size !== 1 || params.getAll('date').length !== 1 || !validRequestDate(date, today)) {
    return json(400, { mode: 'unavailable' });
  }
  const base = origin(config.baseUrl);
  if (!base || typeof config.token !== 'string' || config.token.length < 32) {
    return json(503, { mode: 'unavailable' });
  }
  const accumulated = new Map();
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  try {
    for (const state of authorized) {
      let complete = false;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('deadline exceeded');
        const endpoint = new URL('/api/integrations/boulio/lottery-results', base);
        endpoint.search = new URLSearchParams({ from: date, to: date, state, page: String(page) }).toString();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(PAGE_TIMEOUT_MS, remaining));
        try {
          const response = await fetchImpl(endpoint, {
            method: 'GET', redirect: 'manual', signal: controller.signal,
            headers: { Authorization: `Bearer ${config.token}`, Accept: 'application/json' },
          });
          if (response.status !== 200 || response.type === 'opaqueredirect' ||
              !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
            throw new Error('upstream unavailable');
          }
          const payload = await readPage(response);
          if (appendPage(accumulated, payload, page, date, state) === null) {
            complete = true;
            break;
          }
        } finally { clearTimeout(timer); }
      }
      if (!complete) throw new Error('pagination limit exceeded');
    }
    return json(200, { mode: 'kontak', date, states: [...authorized].map((code) => STATES[code]), results: [...accumulated.values()] });
  } catch {
    return json(503, { mode: 'unavailable' });
  }
}
