export const STATES = Object.freeze({ FL: 'Florida', NY: 'New York', GA: 'Georgia', NJ: 'New Jersey', TN: 'Tennessee', TX: 'Texas' });
export const SESSIONS = Object.freeze({
  FL: ['midday', 'evening'], NY: ['midday', 'evening'], GA: ['midday', 'evening', 'night'],
  NJ: ['midday', 'evening'], TN: ['morning', 'midday', 'evening'],
  TX: ['morning', 'midday', 'evening', 'night'],
});
export const MAX_PAGES = 20;
export const MAX_COMPONENTS = 500;

export function parseAuthorizedStates(value) {
  if (typeof value !== 'string') return null;
  if (value.trim() === '') return new Set();
  const codes = value.split(',').map((part) => part.trim());
  if (codes.some((code) => !Object.hasOwn(STATES, code))) return null;
  return new Set(codes);
}

export function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

export function validRequestDate(value, today) {
  return validDate(value) && value >= '2000-01-01' && value <= today;
}

export function normalizeComponent(item, requestedDate) {
  if (!item || typeof item !== 'object' || Array.isArray(item) || !Object.hasOwn(STATES, item.state)) {
    throw new Error('invalid state');
  }
  const { state, game, draw_date: date, draw_session: session, winning_digits: digits,
    source_attribution: source, verification_status: verificationStatus,
    verified_at: verifiedAt, correction_version: correctionVersion } = item;
  if (date !== requestedDate || !SESSIONS[state].includes(session)) throw new Error('invalid drawing identity');
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (day === 0 && (state === 'TX' || (state === 'TN' && session !== 'evening'))) {
    throw new Error('unscheduled Sunday drawing');
  }
  const width = game === 'pick3' ? 3 : game === 'pick4' ? 4 : 0;
  if (!width || typeof digits !== 'string' || !new RegExp(`^[0-9]{${width}}$`).test(digits)) {
    throw new Error('invalid primary digits');
  }
  let sourceUrl;
  try { sourceUrl = new URL(source); } catch { throw new Error('invalid attribution'); }
  if (sourceUrl.protocol !== 'https:' || !sourceUrl.hostname || sourceUrl.username || sourceUrl.password) {
    throw new Error('invalid attribution');
  }
  if (verificationStatus !== 'source_matched' && verificationStatus !== 'formally_verified') {
    throw new Error('invalid verification status');
  }
  if (correctionVersion !== null ||
      (verificationStatus === 'source_matched' && verifiedAt !== null) ||
      (verificationStatus === 'formally_verified' &&
        (typeof verifiedAt !== 'string' || Number.isNaN(Date.parse(verifiedAt)) || !/([zZ]|[+-]\d\d:\d\d)$/.test(verifiedAt)))) {
    throw new Error('invalid verification metadata');
  }
  return {
    id: `${state}:${game}:${date}:${session}`,
    state: STATES[state], game: game === 'pick3' ? 'Pick 3' : 'Pick 4',
    draw: session[0].toUpperCase() + session.slice(1), date,
    winningNumbers: [...digits], source, publishedAt: verifiedAt,
    verificationStatus, verifiedAt, correctionVersion,
    trustStatus: verificationStatus === 'formally_verified' ? 'verified' : 'source_matched',
  };
}

export function appendPage(accumulator, response, page, requestedDate, requestedState) {
  if (!response || typeof response !== 'object' || Array.isArray(response) ||
      !Array.isArray(response.results) || response.results.length > 100 ||
      !(response.next_page === null || (Number.isInteger(response.next_page) && response.next_page === page + 1))) {
    throw new Error('incomplete or invalid page');
  }
  for (const item of response.results) {
    if (requestedState && item?.state !== requestedState) throw new Error('unexpected state');
    const result = normalizeComponent(item, requestedDate);
    const old = accumulator.get(result.id);
    if (old && JSON.stringify(old) !== JSON.stringify(result)) throw new Error('conflicting pages');
    accumulator.set(result.id, result);
    if (accumulator.size > MAX_COMPONENTS) throw new Error('too many components');
  }
  return response.next_page;
}
