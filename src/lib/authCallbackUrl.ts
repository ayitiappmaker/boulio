export type AuthLinkFailure = 'expired' | 'invalid' | 'missing';

export type EmailOtpType = 'signup' | 'invite' | 'magiclink' | 'recovery' | 'email_change' | 'email';

export type ParsedAuthCallback =
  | { kind: 'error'; reason: AuthLinkFailure }
  | { kind: 'token_hash'; tokenHash: string; otpType: EmailOtpType }
  | { kind: 'code'; code: string; type: string | null }
  | { kind: 'session'; accessToken: string; refreshToken: string; type: string | null };

const OTP_TYPES = new Set<EmailOtpType>(['signup', 'invite', 'magiclink', 'recovery', 'email_change', 'email']);

let pendingAuthCallbackUrl: string | null = null;

const PAYLOAD_KEYS = ['error', 'error_code', 'token_hash', 'code', 'access_token', 'refresh_token'] as const;

export function hasAuthPayload(value: string): boolean {
  const url = parseUrl(value);
  if (!url || !isAuthCallbackUrl(value)) {
    return false;
  }

  const query = url.searchParams;
  const hash = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash);
  return PAYLOAD_KEYS.some((key) => query.get(key) || hash.get(key));
}

export function noteAuthCallbackUrl(url: string | null) {
  if (url && hasAuthPayload(url)) {
    pendingAuthCallbackUrl = url;
  }
}

export function takeAuthCallbackUrl(): string | null {
  const url = pendingAuthCallbackUrl;
  pendingAuthCallbackUrl = null;
  return url;
}

export function isAuthCallbackUrl(value: string): boolean {
  const url = parseUrl(value);
  if (!url) {
    return false;
  }

  if (url.protocol === 'boulio:') {
    const path = callbackPath(url);
    return path === 'auth/callback' || path === 'callback';
  }

  if (url.protocol === 'exp:' || url.protocol === 'exps:') {
    return callbackPath(url).endsWith('auth/callback');
  }

  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return url.pathname.replace(/\/+$/, '') === '/auth/callback';
  }

  return false;
}

const TRUSTED_HTTPS_ORIGINS = new Set(['https://boulio.app', 'https://app.boulio.app']);

export const PRODUCTION_API_ORIGIN = 'https://api.boulio.app';
export const PRODUCTION_AUTH_CALLBACK_URL = 'https://boulio.app/auth/callback';
export const COMMERCIAL_WEB_AUTH_CALLBACK_URL = 'https://app.boulio.app/auth/callback';

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

// Production GoTrue allows the exact consumer and commercial HTTPS callbacks.
// Redirects are selected by flow, never from an arbitrary page origin.
// Loopback development keeps the preview origin because that server has its
// own allowlist and must not be added to production.
export function selectAuthRedirectUrl(apiUrl: string, webOrigin: string | null, flow: 'consumer' | 'commercial' = 'consumer'): string {
  const api = parseUrl(apiUrl.trim());
  const page = webOrigin ? parseUrl(webOrigin) : null;
  if (flow === 'commercial' && page && !(api && isLoopbackHost(api.hostname) && isLoopbackHost(page.hostname))) {
    return COMMERCIAL_WEB_AUTH_CALLBACK_URL;
  }
  if (api?.origin === PRODUCTION_API_ORIGIN) {
    return PRODUCTION_AUTH_CALLBACK_URL;
  }

  if (
    api &&
    page &&
    (api.protocol === 'http:' || api.protocol === 'https:') &&
    isLoopbackHost(api.hostname) &&
    (page.protocol === 'http:' || page.protocol === 'https:') &&
    isLoopbackHost(page.hostname)
  ) {
    return `${page.origin}/auth/callback`;
  }

  return PRODUCTION_AUTH_CALLBACK_URL;
}

export function isUnverifiedAppScheme(value: string): boolean {
  const url = parseUrl(value);
  if (!url) {
    return false;
  }
  return url.protocol === 'boulio:' || url.protocol === 'exp:' || url.protocol === 'exps:';
}

function isTrustedWebCallback(url: URL): boolean {
  if (url.protocol === 'http:') {
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  }
  if (url.protocol === 'https:') {
    return TRUSTED_HTTPS_ORIGINS.has(url.origin);
  }
  return false;
}

export function parseAuthCallback(value: string): ParsedAuthCallback {
  if (!isAuthCallbackUrl(value)) {
    return { kind: 'error', reason: 'invalid' };
  }

  const url = parseUrl(value);
  if (!url) {
    return { kind: 'error', reason: 'invalid' };
  }

  // Custom schemes are not verified by the operating system. Another app can
  // register boulio:// or exp:// and receive whatever the link carries, so
  // session tokens and one-time codes are accepted only from a trusted HTTPS
  // callback or a loopback web preview.
  if (isUnverifiedAppScheme(value) || !isTrustedWebCallback(url)) {
    return { kind: 'error', reason: 'invalid' };
  }

  const query = url.searchParams;
  const hash = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash);
  const read = (name: string) => query.get(name) || hash.get(name);
  const errorCode = read('error_code');
  const error = read('error');

  if (error || errorCode) {
    return { kind: 'error', reason: failureReason(errorCode, read('error_description')) };
  }

  const type = read('type');
  const tokenHash = read('token_hash');
  if (tokenHash) {
    const otpType = toOtpType(type);
    if (!otpType) {
      return { kind: 'error', reason: 'invalid' };
    }
    return { kind: 'token_hash', tokenHash, otpType };
  }

  const code = read('code');
  if (code) {
    return { kind: 'code', code, type };
  }

  const accessToken = hash.get('access_token');
  const refreshToken = hash.get('refresh_token');
  if (accessToken && refreshToken) {
    return { kind: 'session', accessToken, refreshToken, type };
  }

  return { kind: 'error', reason: 'missing' };
}

export function failureReason(code: string | null | undefined, message: string | null | undefined): AuthLinkFailure {
  const value = `${code ?? ''} ${message ?? ''}`.toLowerCase();
  if (
    value.includes('expired') ||
    value.includes('already') ||
    value.includes('not found') ||
    value.includes('otp_expired') ||
    value.includes('flow_state')
  ) {
    return 'expired';
  }
  return 'invalid';
}

export function toOtpType(value: string | null): EmailOtpType | null {
  if (value && OTP_TYPES.has(value as EmailOtpType)) {
    return value as EmailOtpType;
  }
  return null;
}

export function isRecoveryType(value: string | null): boolean {
  return value === 'recovery';
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function callbackPath(url: URL): string {
  const path = `${url.hostname}${url.pathname}`.replace(/^\/+|\/+$/g, '');
  return path.replace(/^--\//, '');
}
