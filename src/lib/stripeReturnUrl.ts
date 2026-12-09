const STRIPE_RETURN_PATHS = new Set(['stripe-redirect', 'safepay']);

export function isStripePaymentReturnUrl(value: string): boolean {
  const url = parseUrl(value);
  if (!url) {
    return false;
  }

  if (url.protocol === 'boulio:') {
    return STRIPE_RETURN_PATHS.has(returnPath(url));
  }

  if (url.protocol === 'exp:' || url.protocol === 'exps:') {
    const path = `${url.hostname}${url.pathname}`;
    return path.includes('stripe-redirect') || path.includes('/safepay');
  }

  return false;
}

function returnPath(url: URL): string {
  return `${url.hostname}${url.pathname}`.replace(/^\/+|\/+$/g, '').replace(/^--\//, '');
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
