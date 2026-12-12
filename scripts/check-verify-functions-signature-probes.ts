import { readFileSync } from 'node:fs';

import {
  signStripePayload,
  verifyStripeSignature,
} from '../supabase/functions/_shared/paymentIntegrity.ts';

const verifySource = readFileSync('deploy/self-hosted/scripts/verify-functions.py', 'utf8');
let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

check(
  'verify-functions uses current Unix timestamp for invalid-signature probe',
  verifySource.includes('now_unix = int(time.time())') &&
    verifySource.includes('stripe-signature": f"t={now_unix},v1=00"') &&
    verifySource.includes('"INVALID_SIGNATURE"')
);

check(
  'verify-functions has a separate expired-timestamp probe',
  verifySource.includes('stripe-webhook expired signature timestamp') &&
    verifySource.includes('"stripe-signature": "t=1,v1=00"') &&
    verifySource.includes('"SIGNATURE_TIMESTAMP_INVALID"')
);

check(
  'expired probe remains after the current-timestamp invalid signature probe',
  verifySource.indexOf('f"t={now_unix},v1=00"') <
    verifySource.indexOf('stripe-webhook expired signature timestamp')
);

async function main() {
  const secret = 'whsec_probe';
  const body = '{"id":"evt_probe","type":"checkout.session.completed","livemode":false}';
  const nowSeconds = Math.floor(Date.now() / 1000);

  const invalidCurrent = await verifyStripeSignature(body, `t=${nowSeconds},v1=00`, secret, nowSeconds);
  const expired = await verifyStripeSignature(body, 't=1,v1=00', secret, nowSeconds);
  const valid = await verifyStripeSignature(body, await signStripePayload(body, secret, nowSeconds), secret, nowSeconds);

  check(
    'current timestamp with wrong v1 is INVALID_SIGNATURE',
    !invalidCurrent.ok && invalidCurrent.code === 'INVALID_SIGNATURE'
  );
  check(
    'expired timestamp with dummy v1 is SIGNATURE_TIMESTAMP_INVALID',
    !expired.ok && expired.code === 'SIGNATURE_TIMESTAMP_INVALID'
  );
  check('valid current signature still passes', valid.ok);

  if (failed > 0) {
    console.error(`${failed} verify-functions signature probe checks failed`);
    process.exit(1);
  }
  console.log('verify-functions signature probe checks passed');
}

void main();
