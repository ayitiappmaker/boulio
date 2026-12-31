export function getWebRouteRedirect(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, '') || '/';

  if (
    path === '/business' ||
    /^\/store\/[^/]+$/.test(path) ||
    path.startsWith('/business/') ||
    path === '/auth/callback' ||
    path.startsWith('/admin/') ||
    path === '/checkout-success' ||
    /^\/request\/[^/]+$/.test(path)
  ) {
    return null;
  }

  if (path === '/login' || path === '/register-choice') {
    return '/business/login';
  }

  return '/business';
}
