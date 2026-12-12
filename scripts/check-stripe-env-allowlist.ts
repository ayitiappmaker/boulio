import { readFileSync } from 'node:fs';

const router = readFileSync('deploy/self-hosted/functions/main/index.ts', 'utf8');
const compose = readFileSync('deploy/self-hosted/docker-compose.yml', 'utf8');
const verify = readFileSync('deploy/self-hosted/scripts/verify-functions.py', 'utf8');
let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

function allowlistBlock(functionName: string) {
  const match = router.match(
    new RegExp(`'${functionName}': \\[([\\s\\S]*?)\\],`)
  );
  return match?.[1] ?? '';
}

const stripeWebhook = allowlistBlock('stripe-webhook');
const admin = allowlistBlock('admin-fulfillment-action');
const fulfill = allowlistBlock('fulfill-topup');
const createPayment = allowlistBlock('create-payment');

check(
  'stripe-webhook allowlist includes STRIPE_SECRET_KEY for read-only refund lookups',
  stripeWebhook.includes("'STRIPE_SECRET_KEY'")
);

check(
  'admin-fulfillment-action allowlist includes STRIPE_SECRET_KEY for reconcile_refund verification',
  admin.includes("'STRIPE_SECRET_KEY'")
);

check(
  'create-payment keep Stripe secret; fulfill-topup stays isolated from it',
  createPayment.includes("'STRIPE_SECRET_KEY'") && !fulfill.includes("'STRIPE_SECRET_KEY'")
);

check(
  'stripe-webhook and admin-fulfillment-action remain isolated from DT One credentials',
  !stripeWebhook.includes('DTONE_API_') && !admin.includes('DTONE_API_')
);

check(
  'Compose supplies STRIPE_SECRET_KEY to Edge Runtime',
  compose.includes('STRIPE_SECRET_KEY: ${STRIPE_SECRET_KEY:-}')
);

check(
  'verify-functions requires Stripe secret for webhook and admin reconcile paths',
  verify.includes('stripe-webhook') &&
    verify.includes('admin-fulfillment-action') &&
    verify.includes('allowlist is missing STRIPE_SECRET_KEY for read-only refund verification') &&
    verify.includes('fulfill-topup allowlist must not receive STRIPE_SECRET_KEY')
);

if (failed > 0) {
  console.error(`${failed} Stripe env allowlist checks failed`);
  process.exit(1);
}

console.log('Stripe env allowlist checks passed');
