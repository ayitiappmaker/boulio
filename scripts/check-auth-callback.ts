import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  failureReason,
  hasAuthPayload,
  isAuthCallbackUrl,
  isRecoveryType,
  isUnverifiedAppScheme,
  parseAuthCallback,
  PRODUCTION_AUTH_CALLBACK_URL,
  COMMERCIAL_WEB_AUTH_CALLBACK_URL,
  selectAuthRedirectUrl,
} from '../src/lib/authCallbackUrl.ts';
import { isStripePaymentReturnUrl } from '../src/lib/stripeReturnUrl.ts';
import { isPasswordLongEnough, isPasswordTooShortMessage, MINIMUM_PASSWORD_LENGTH } from '../src/lib/passwordPolicy.ts';

let failed = 0;

function check(name: string, condition: boolean) {
  if (!condition) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

const sessionUrl = 'https://boulio.app/auth/callback#access_token=access-sample&refresh_token=refresh-sample&type=signup';
const session = parseAuthCallback(sessionUrl);
check('implicit session', session.kind === 'session' && session.type === 'signup' && !isRecoveryType(session.type));
check('session tokens present', session.kind === 'session' && session.accessToken === 'access-sample' && session.refreshToken === 'refresh-sample');

const recoveryUrl = 'https://boulio.app/auth/callback?token_hash=hash-sample&type=recovery';
const recovery = parseAuthCallback(recoveryUrl);
check('https recovery code', recovery.kind === 'token_hash' && recovery.otpType === 'recovery' && isRecoveryType(recovery.otpType));

const schemeSession = parseAuthCallback('boulio://auth/callback#access_token=access-sample&refresh_token=refresh-sample&type=recovery');
check('custom scheme session is rejected', schemeSession.kind === 'error' && schemeSession.reason === 'invalid');
const schemeCode = parseAuthCallback('boulio://auth/callback?token_hash=hash-sample&type=email');
check('custom scheme one-time code is rejected', schemeCode.kind === 'error' && schemeCode.reason === 'invalid');
check('custom scheme is unverified', isUnverifiedAppScheme('boulio://auth/callback') && isUnverifiedAppScheme('exp://127.0.0.1:8081/--/auth/callback'));

const expiredUrl = 'http://127.0.0.1:8081/auth/callback?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
const expired = parseAuthCallback(expiredUrl);
check('expired link', expired.kind === 'error' && expired.reason === 'expired');

const reused = parseAuthCallback('https://boulio.app/auth/callback#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+already+been+used');
check('reused link', reused.kind === 'error' && reused.reason === 'expired');

const invalid = parseAuthCallback('https://boulio.app/auth/callback?error=access_denied&error_code=validation_failed');
check('invalid link', invalid.kind === 'error' && invalid.reason === 'invalid');

const tokenHash = parseAuthCallback('https://boulio.app/auth/callback?token_hash=hash-sample&type=email');
check('token hash', tokenHash.kind === 'token_hash' && tokenHash.otpType === 'email' && tokenHash.tokenHash === 'hash-sample');
const commercialTokenHash = parseAuthCallback('https://app.boulio.app/auth/callback?token_hash=hash-sample&type=email');
check('commercial web token hash', commercialTokenHash.kind === 'token_hash' && commercialTokenHash.otpType === 'email' && commercialTokenHash.tokenHash === 'hash-sample');
check('commercial callback rejects missing token type', parseAuthCallback('https://app.boulio.app/auth/callback?token_hash=hash-sample').kind === 'error');
check('commercial callback rejects empty token', parseAuthCallback('https://app.boulio.app/auth/callback?token_hash=&type=email').kind === 'error');

const code = parseAuthCallback('https://boulio.app/auth/callback?code=code-sample&type=signup');
check('https pkce code', code.kind === 'code' && code.code === 'code-sample');
const expoCode = parseAuthCallback('exp://127.0.0.1:8081/--/auth/callback?code=code-sample&type=signup');
check('expo scheme code is rejected', expoCode.kind === 'error' && expoCode.reason === 'invalid');
const foreignHost = parseAuthCallback('https://evil.example/auth/callback?token_hash=hash-sample&type=email');
check('foreign host is rejected', foreignHost.kind === 'error' && foreignHost.reason === 'invalid');
check('commercial lookalike host is rejected', parseAuthCallback('https://app.boulio.app.evil.example/auth/callback?token_hash=hash-sample&type=email').kind === 'error');
check('commercial callback rejects alternate port', parseAuthCallback('https://app.boulio.app:444/auth/callback?token_hash=hash-sample&type=email').kind === 'error');

check('stripe payment return is not an auth callback', isStripePaymentReturnUrl('boulio://stripe-redirect') && !isAuthCallbackUrl('boulio://stripe-redirect') && !hasAuthPayload('boulio://safepay?code=not-auth'));
check('stripe return does not parse as an email callback', parseAuthCallback('boulio://stripe-redirect?code=not-auth').kind === 'error');
check('email callback is not a stripe return', !isStripePaymentReturnUrl('https://boulio.app/auth/callback?code=code-sample&type=signup'));
check('rejects other path', parseAuthCallback('https://boulio.app/login#access_token=access-sample&refresh_token=refresh-sample').kind === 'error');
check('rejects other scheme', !isAuthCallbackUrl('sms://boulio.app/auth/callback'));
check('callback may carry an ignored redirect parameter', isAuthCallbackUrl('https://boulio.app/auth/callback?redirect_to=https://evil.example'));
check('https callback path', isAuthCallbackUrl('https://boulio.app/auth/callback'));
check('custom scheme', isAuthCallbackUrl('boulio://auth/callback'));
check('triple slash scheme', isAuthCallbackUrl('boulio:///auth/callback'));
check('missing params', parseAuthCallback('https://boulio.app/auth/callback').kind === 'error' && parseAuthCallback('https://boulio.app/auth/callback').reason === 'missing');
check('payload detection', hasAuthPayload(expiredUrl) && hasAuthPayload(sessionUrl) && !hasAuthPayload('https://boulio.app/auth/callback?redirect_to=https://evil.example') && !hasAuthPayload('https://boulio.app/auth/callback'));
check('failure classifier', failureReason('otp_expired', null) === 'expired' && failureReason('validation_failed', null) === 'invalid');

const openRedirect = parseAuthCallback('https://boulio.app/auth/callback?next=https://evil.example&token_hash=hash-sample&type=signup');
check('ignores next parameter', openRedirect.kind === 'token_hash' && openRedirect.otpType === 'signup');

check('password minimum is 12', MINIMUM_PASSWORD_LENGTH === 12 && isPasswordLongEnough('123456789012') && !isPasswordLongEnough('12345678901'));
check('password policy message', isPasswordTooShortMessage('Password should be at least 12 characters') && !isPasswordTooShortMessage('Invalid login credentials'));

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const callbackPage = read('deploy/auth-callback/index.html');
check('fallback page does not use a custom scheme', !callbackPage.includes('boulio://') && !callbackPage.includes('location.search'));
check('fallback page drops reusable session fragments', callbackPage.includes('access_token=') && callbackPage.includes('refresh_token=') && callbackPage.includes('replaceState'));

const confirmationTemplate = read('deploy/auth-email/confirmation.html');
const recoveryTemplate = read('deploy/auth-email/recovery.html');
check('confirmation email is a one-time code', confirmationTemplate.includes('{{ .TokenHash }}') && confirmationTemplate.includes('type=email') && !confirmationTemplate.includes('ConfirmationURL') && !confirmationTemplate.includes('access_token'));
check('recovery email is a one-time code', recoveryTemplate.includes('{{ .TokenHash }}') && recoveryTemplate.includes('type=recovery') && !recoveryTemplate.includes('ConfirmationURL'));

const compose = read('deploy/self-hosted/docker-compose.yml');
const exampleEnv = read('deploy/self-hosted/.env.example');
check('gotrue password minimum is 12', compose.includes('GOTRUE_PASSWORD_MIN_LENGTH: "12"'));
check('gotrue templates are the one-time email files', compose.includes('https://boulio.app/auth/email/confirmation.html') && compose.includes('https://boulio.app/auth/email/recovery.html'));
check('production allowlist has no custom scheme', exampleEnv.includes('ADDITIONAL_REDIRECT_URLS=https://boulio.app/auth/callback') && !exampleEnv.includes('boulio://'));
const allowlist = exampleEnv.split('\n').find((line) => line.startsWith('ADDITIONAL_REDIRECT_URLS=')) ?? '';
check('production allowlist has exact consumer and commercial callbacks', allowlist === 'ADDITIONAL_REDIRECT_URLS=https://boulio.app/auth/callback,https://app.boulio.app/auth/callback');

const approved = PRODUCTION_AUTH_CALLBACK_URL;
check('approved callback constant', approved === 'https://boulio.app/auth/callback');
check('commercial callback constant', COMMERCIAL_WEB_AUTH_CALLBACK_URL === 'https://app.boulio.app/auth/callback');
check('commercial web production redirect', selectAuthRedirectUrl('https://api.boulio.app', 'https://app.boulio.app', 'commercial') === COMMERCIAL_WEB_AUTH_CALLBACK_URL);
check('commercial web redirect survives alternate API origin', selectAuthRedirectUrl('https://boulio.app/api/auth/v1', 'https://app.boulio.app', 'commercial') === COMMERCIAL_WEB_AUTH_CALLBACK_URL);
check('commercial web redirect ignores untrusted page origin', selectAuthRedirectUrl('https://api.boulio.app', 'https://preview.example', 'commercial') === COMMERCIAL_WEB_AUTH_CALLBACK_URL);
check('commercial native production redirect keeps consumer callback', selectAuthRedirectUrl('https://api.boulio.app', null, 'commercial') === approved);
check('commercial local preview stays local', selectAuthRedirectUrl('http://127.0.0.1:8000', 'http://localhost:8081', 'commercial') === 'http://localhost:8081/auth/callback');
for (const page of [
  'https://boulio.app',
  'http://localhost:8081',
  'http://127.0.0.1:8081',
  'https://www.boulio.app',
  'https://evil.example',
  'https://boulio.app.evil.example',
  'http://boulio.app',
  null,
] as const) {
  check(`production api ignores ${page ?? 'native'}`, selectAuthRedirectUrl('https://api.boulio.app', page) === approved);
}
check('production api with a trailing slash', selectAuthRedirectUrl('https://api.boulio.app/', 'http://localhost:8081') === approved);
check('production api with a path', selectAuthRedirectUrl('https://api.boulio.app/auth/v1', 'https://preview.example') === approved);
check('lookalike api does not use its page', selectAuthRedirectUrl('https://api.boulio.app.evil.example', 'https://evil.example') === approved);
check('userinfo lookalike does not use its page', selectAuthRedirectUrl('https://api.boulio.app@evil.example', 'https://evil.example') === approved);
check('plain http api host does not use localhost', selectAuthRedirectUrl('http://api.boulio.app', 'http://localhost:8081') === approved);
check('local preview callback', selectAuthRedirectUrl('http://127.0.0.1:8000', 'http://localhost:8081') === 'http://localhost:8081/auth/callback');
check('forwarded local preview callback', selectAuthRedirectUrl('http://127.0.0.1:18000', 'http://127.0.0.1:8081') === 'http://127.0.0.1:8081/auth/callback');
check('localhost api keeps the localhost page', selectAuthRedirectUrl('http://localhost:8000', 'http://localhost:8081') === 'http://localhost:8081/auth/callback');
check('ipv6 loopback preview callback', selectAuthRedirectUrl('http://[::1]:8000', 'http://[::1]:8081') === 'http://[::1]:8081/auth/callback');
check('local api without a page uses the approved callback', selectAuthRedirectUrl('http://127.0.0.1:8000', null) === approved);
check('local api rejects a non-loopback page', selectAuthRedirectUrl('http://127.0.0.1:8000', 'https://evil.example') === approved);
const localCallback = selectAuthRedirectUrl('http://127.0.0.1:8000', 'http://localhost:8081');
check('callbacks have no query or hash', !approved.includes('?') && !approved.includes('#') && !localCallback.includes('?') && !localCallback.includes('#'));
const parsedApproved = parseAuthCallback(approved);
const parsedLocal = parseAuthCallback(localCallback);
check('approved callback is a trusted path', parsedApproved.kind === 'error' && parsedApproved.reason === 'missing');
check('local callback is a trusted path', parsedLocal.kind === 'error' && parsedLocal.reason === 'missing');

const authSource = read('src/lib/auth.ts');
check('registration requests the selected callback', authSource.includes('emailRedirectTo: getAuthRedirectUrl(flow)'));
check('resend requests the selected callback', authSource.includes("type: 'signup'") && authSource.includes('emailRedirectTo: getAuthRedirectUrl(flow)'));
check('recovery requests the selected callback', authSource.includes('redirectTo: getAuthRedirectUrl()'));
check('callback selection follows the configured api', authSource.includes("selectAuthRedirectUrl(readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_URL'), webOrigin, flow)"));
const businessRegistration = read('src/app/business/register.tsx');
const businessLogin = read('src/app/business/login.tsx');
check('commercial registration selects commercial flow', businessRegistration.includes("password,\n          'commercial'"));
check('reseller and operator registration remain available', businessRegistration.includes("useState<CommercialAccountType>('retailer')") && businessRegistration.includes("'operator'"));
check('business login resumes saved registration', businessLogin.includes('getRegistrationDraft(') && businessLogin.includes('registerCommercialAccount(draft)') && businessLogin.includes('clearRegistrationDraft()'));
check('commercial confirmation and login can resend', businessRegistration.includes("resendSignupConfirmation(verificationEmail, 'commercial')") && businessLogin.includes("resendSignupConfirmation(email.trim().toLowerCase(), 'commercial')"));
const callbackScreen = read('src/app/auth/callback.tsx');
check('commercial callback stays in business journey', callbackScreen.includes("window.location.hostname === 'app.boulio.app'") && callbackScreen.includes("isCommercial ? '/business/login' : '/login'"));
check('web origin is not returned unconditionally', !authSource.includes('return `${window.location.origin}/auth/callback`'));
check('fallback page does not transmit the address', !callbackPage.includes('fetch(') && !callbackPage.includes('XMLHttpRequest') && !callbackPage.includes('sendBeacon') && !callbackPage.includes('console.'));

const translations = read('src/lib/i18n.ts');
check('password length copy is 12 in every language', translations.includes("'Use at least 12 characters.'") && translations.includes("'Sèvi ak omwen 12 karaktè.'") && translations.includes("'Utilisez au moins 12 caractères.'") && translations.includes("'Usa al menos 12 caracteres.'") && translations.includes("'Use pelo menos 12 caracteres.'") && !translations.includes('at least 6') && !translations.includes('omwen 6'));

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}

console.log('auth callback checks passed');
