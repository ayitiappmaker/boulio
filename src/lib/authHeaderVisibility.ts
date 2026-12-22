const AUTHENTICATION_SCREENS = new Set([
  '/login',
  '/register-choice',
  '/business/login',
  '/business/register',
]);

export function isAuthenticationScreenPath(pathname: string): boolean {
  return AUTHENTICATION_SCREENS.has(pathname.replace(/\/$/, ''));
}
