const KEY = 'boulio.commercial.agent.invitation.v1';
const TOKEN = /^[0-9a-f]{64}$/;

export function getAgentInvitationToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.localStorage.getItem(KEY);
    if (!value) return null;
    const parsed = JSON.parse(value);
    if (typeof parsed.token === 'string' && TOKEN.test(parsed.token) &&
        typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt < 7 * 86400000) {
      return parsed.token;
    }
    window.localStorage.removeItem(KEY);
  } catch { return null; }
  return null;
}

export function clearAgentInvitationToken() {
  if (typeof window === 'undefined') return;
  try { window.localStorage.removeItem(KEY); } catch { /* Storage may be unavailable. */ }
}

// Imported before Expo Router and analytics. URL fragments are not sent in HTTP
// requests or Referrer headers; remove the token before app initialization too.
if (typeof window !== 'undefined' && window.location?.pathname === '/business/invite') {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const token = hash.get('token');
  if (token && TOKEN.test(token)) {
    try { window.localStorage.setItem(KEY, JSON.stringify({ token, savedAt: Date.now() })); }
    catch { /* The invitation page will show a storage error. */ }
  }
  if (window.location.hash) window.history.replaceState(window.history.state, '', '/business/invite');
}
