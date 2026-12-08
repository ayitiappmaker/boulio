import {
  failureReason,
  hasAuthPayload,
  isAuthCallbackUrl,
  isRecoveryType,
  parseAuthCallback,
} from '../src/lib/authCallbackUrl.ts';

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

const recoveryUrl = 'boulio://auth/callback#access_token=access-sample&refresh_token=refresh-sample&type=recovery';
const recovery = parseAuthCallback(recoveryUrl);
check('native recovery', recovery.kind === 'session' && recovery.type === 'recovery' && isRecoveryType(recovery.type));

const expiredUrl = 'http://127.0.0.1:8081/auth/callback?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
const expired = parseAuthCallback(expiredUrl);
check('expired link', expired.kind === 'error' && expired.reason === 'expired');

const reused = parseAuthCallback('https://boulio.app/auth/callback#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+already+been+used');
check('reused link', reused.kind === 'error' && reused.reason === 'expired');

const invalid = parseAuthCallback('https://boulio.app/auth/callback?error=access_denied&error_code=validation_failed');
check('invalid link', invalid.kind === 'error' && invalid.reason === 'invalid');

const tokenHash = parseAuthCallback('https://boulio.app/auth/callback?token_hash=hash-sample&type=email');
check('token hash', tokenHash.kind === 'token_hash' && tokenHash.otpType === 'email' && tokenHash.tokenHash === 'hash-sample');

const code = parseAuthCallback('exp://127.0.0.1:8081/--/auth/callback?code=code-sample&type=signup');
check('pkce code', code.kind === 'code' && code.code === 'code-sample');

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

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}

console.log('auth callback checks passed');
