import { hasAuthPayload, isAuthCallbackUrl, noteAuthCallbackUrl } from './authCallbackUrl';

// Expo Router records window.location while its own module loads, then writes
// that hash and query back on later navigations. Save a real confirmation
// payload, and drop every callback query and hash before the router sees it.
if (typeof window !== 'undefined' && window.location?.href) {
  const href = window.location.href;
  if (isAuthCallbackUrl(href) && (window.location.search || window.location.hash)) {
    if (hasAuthPayload(href)) {
      noteAuthCallbackUrl(href);
    }
    window.history.replaceState(window.history.state, '', '/auth/callback');
  }
}
