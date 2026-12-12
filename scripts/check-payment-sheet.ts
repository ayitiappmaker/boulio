import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hasAuthPayload, isAuthCallbackUrl, parseAuthCallback } from '../src/lib/authCallbackUrl.ts';
import { getRecipientReceivesLabel } from '../src/lib/topupProductDisplay.ts';
import { isStripePaymentReturnUrl } from '../src/lib/stripeReturnUrl.ts';
import {
  beginPaymentAttempt,
  buildTopUpReviewRows,
  canUsePublishableKey,
  containsSensitivePaymentData,
  endPaymentAttempt,
  orderCanBeReused,
  paymentEventProperties,
  redactPaymentText,
  resumeUnresolvedTopUpOrder,
  runTopUpPayment,
  type TopUpPaymentRequest,
} from '../src/lib/topupPaymentSession.ts';
import type { TopUpOrderRecord } from '../src/lib/topupOrders.ts';
import type { TopUpProduct } from '../src/lib/types.ts';
import { formatServiceTotal } from '../src/lib/paymentFlow.ts';

let failed = 0;

function check(name: string, condition: boolean) {
  if (!condition) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const orderId = '33333333-3333-4333-8333-333333333333';
const productId = '55555555-5555-4555-8555-555555555555';
const clientSecret = 'pi_test_secret_do_not_log';
const publishableKey = 'pk_test_boulio_example';

function order(patch: Partial<TopUpOrderRecord> = {}): TopUpOrderRecord {
  return {
    id: orderId,
    productId,
    carrier: 'Natcom',
    productType: 'airtime',
    productName: 'Natcom Airtime $5',
    recipientPhone: '50937000000',
    recipientName: 'Manman',
    amountUsd: 5,
    serviceFeeUsd: 0.99,
    totalUsd: 5.99,
    status: 'pending_payment',
    paymentStatus: 'unpaid',
    supplierStatus: 'not_sent',
    supplierReference: null,
    senderPhone: null,
    senderEmail: null,
    senderPhoneVerifiedAt: null,
    createdAt: '2026-12-09T00:00:00Z',
    updatedAt: null,
    ...patch,
  };
}

const natcomProduct: TopUpProduct = {
  id: productId,
  carrier: 'Natcom',
  productType: 'airtime',
  active: true,
  name: 'Natcom Airtime $5',
  bundleLabel: null,
  amountUsd: 5,
  serviceFeeUsd: 0.99,
  totalUsd: 5.99,
  label: 'Natcom Airtime $5',
  price: 5,
  serviceFee: 0.99,
  externalProductMetadata: { recipient_receives: '647.21 HTG' },
};

const rows = buildTopUpReviewRows({
  recipientLabel: getRecipientReceivesLabel(natcomProduct),
  recipientName: 'Manman',
  phone: '+509 37 00 00 00',
  carrier: 'Natcom',
  productName: natcomProduct.name,
  amountUsd: natcomProduct.amountUsd,
  serviceFeeUsd: natcomProduct.serviceFeeUsd,
  totalUsd: natcomProduct.totalUsd,
  labels: {
    recipientReceives: 'Recipient receives',
    customerPays: 'Customer pays',
    servicePrice: 'Service price',
    serviceFee: 'Service fee',
    phoneNumber: 'Phone number',
    recipientName: 'Recipient name',
    carrier: 'Carrier',
    product: 'Product',
  },
  formatMoney: formatServiceTotal,
});
check('recipient value comes from the product record', rows[0]?.value === '647.21 HTG' && rows[0]?.prominent === true);
check('customer total comes from the product record', rows.find((row) => row.label === 'Customer pays')?.value === '$5.99');
check('carrier and recipient stay with the payment summary', rows[1]?.value === 'Natcom' && rows.some((row) => row.value === 'Manman'));

const screenSource = read('src/app/topup.tsx');
const paymentSource = read('src/lib/payments.ts');
const sheetSource = read('src/lib/nativePaymentSheet.native.ts');
const providerSource = read('src/components/AppStripeProvider.native.tsx');
const requestSource = read('src/app/[...requestPath].tsx');
check('review screen does not hardcode the Natcom amount', !screenSource.includes('647.21') && !screenSource.includes('5.99'));
check('top-up screen does not open hosted checkout', !screenSource.includes('openCheckoutUrl'));
check('data-request checkout still opens the hosted session', requestSource.includes('openCheckoutUrl'));
check('payment requests are not logged', !paymentSource.includes('console.'));
check('card sheet does not enable wallets or saved cards', !sheetSource.includes('applePay') && !sheetSource.includes('googlePay') && !sheetSource.includes('customerId'));
check(
  'provider uses the shared publishable key check',
  providerSource.includes('canUsePublishableKey') && !providerSource.includes("startsWith('pk_test_')") && !providerSource.includes('sk_')
);

function memoryStore() {
  let value: string | null = null;
  return {
    read: async () => value,
    write: async (next: string | null) => {
      value = next;
    },
    current: () => value,
  };
}

async function attempt(options: {
  platform?: 'ios' | 'android' | 'web';
  publishableKey?: string;
  existing?: TopUpOrderRecord | null;
  inFlight?: boolean;
  present?: { code: string; message: string } | null;
  init?: { code: string; message: string } | null;
  payment?: TopUpPaymentRequest;
  refreshes?: TopUpOrderRecord[];
  create?: () => Promise<TopUpOrderRecord>;
  attempts?: number;
}) {
  const store = memoryStore();
  let creates = 0;
  let initCalls = 0;
  let presentCalls = 0;
  let waits = 0;
  const refreshes = [...(options.refreshes ?? [order()])];
  const result = await runTopUpPayment({
    platform: options.platform ?? 'ios',
    publishableKey: options.publishableKey ?? publishableKey,
    purchase: { productId, recipientPhone: '50937000000' },
    existingOrder: options.existing ?? null,
    inFlight: options.inFlight ?? false,
    createOrder: async () => {
      creates += 1;
      return options.create ? options.create() : order();
    },
    requestPayment: async () => options.payment ?? { status: 'payment_intent_ready', clientSecret },
    initPaymentSheet: async (secret) => {
      initCalls += 1;
      check('sheet initialization receives the client secret only in memory', secret === clientSecret);
      return options.init ?? null;
    },
    presentPaymentSheet: async () => {
      presentCalls += 1;
      return options.present === undefined ? null : options.present;
    },
    refreshOrder: async () => refreshes.shift() ?? order(),
    rememberOrderId: store.write,
    wait: async () => {
      waits += 1;
    },
    confirmationAttempts: options.attempts ?? 2,
    confirmationDelayMs: 0,
  });
  return { result, creates, initCalls, presentCalls, waits, store };
}

const ready = await attempt({
  present: null,
  refreshes: [order({ paymentStatus: 'paid', status: 'paid' })],
});
check(
  'a mocked client secret initializes PaymentSheet and waits for backend confirmation',
  ready.result.phase === 'confirmed' &&
    ready.result.initializedSheet &&
    ready.result.presentedSheet &&
    ready.result.markedPaidLocally === false &&
    ready.result.delivered === false &&
    ready.creates === 1
);
check('confirmed payment analytics omit the client secret', !containsSensitivePaymentData(paymentEventProperties({ phase: 'confirmed', priceUsd: 5.99 })));

const lock = { current: false };
check('the first payment press starts', beginPaymentAttempt(lock));
const repeat = await attempt({ inFlight: !beginPaymentAttempt(lock), existing: order() });
endPaymentAttempt(lock);
check('a repeated press does not create another order', !beginPaymentAttempt({ current: true }) && repeat.result.createdOrder === false && repeat.creates === 0 && repeat.initCalls === 0);

const canceled = await attempt({ existing: order(), present: { code: 'Canceled', message: 'Canceled' } });
check(
  'cancellation keeps the same unpaid order',
  canceled.result.phase === 'canceled' &&
    canceled.result.order?.id === orderId &&
    canceled.result.order?.paymentStatus === 'unpaid' &&
    canceled.creates === 0 &&
    canceled.result.markedPaidLocally === false
);

const failedPayment = await attempt({ existing: order(), present: { code: 'Failed', message: 'Card declined' } });
check(
  'payment failure keeps the same unpaid order',
  failedPayment.result.phase === 'unsuccessful' && failedPayment.result.order?.id === orderId && failedPayment.creates === 0
);

const interrupted = await attempt({ existing: order(), init: { code: 'Failed', message: 'Interrupted' } });
const retried = await attempt({
  existing: interrupted.result.order,
  present: null,
  refreshes: [order({ paymentStatus: 'paid', status: 'paid' })],
});
check(
  'an interrupted payment retries the same order',
  interrupted.result.phase === 'unsuccessful' &&
    orderCanBeReused(interrupted.result.order, { productId, recipientPhone: '50937000000' }) &&
    retried.creates === 0 &&
    retried.result.order?.id === orderId &&
    retried.result.phase === 'confirmed'
);

let refreshCount = 0;
const delayed = await attempt({
  existing: order(),
  attempts: 3,
  refreshes: [order(), order(), order({ paymentStatus: 'paid', status: 'paid', supplierStatus: 'not_sent' })],
});
refreshCount = delayed.waits;
check(
  'backend confirmation can arrive after the sheet closes',
  delayed.result.phase === 'confirmed' && delayed.result.delivered === false && refreshCount === 2 && delayed.result.markedPaidLocally === false
);

const pending = await attempt({ existing: order(), attempts: 2, refreshes: [order(), order()] });
check('an unresolved backend payment stays processing', pending.result.phase === 'processing' && pending.store.current() === orderId);

const stored = memoryStore();
await stored.write(orderId);
const restarted = await resumeUnresolvedTopUpOrder({
  readOrderId: stored.read,
  fetchOrder: async () => order(),
  clearOrderId: async () => stored.write(null),
});
const resumed = await attempt({ existing: restarted.order, present: null, refreshes: [order()] });
check(
  'an app restart resumes the unresolved order',
  restarted.decision === 'resume' && restarted.order?.id === orderId && resumed.creates === 0 && resumed.result.phase === 'processing'
);

const paidRestart = await resumeUnresolvedTopUpOrder({
  readOrderId: async () => orderId,
  fetchOrder: async () => order({ paymentStatus: 'paid', status: 'paid', supplierStatus: 'not_sent' }),
  clearOrderId: async () => undefined,
});
check(
  'a restarted paid order is confirmed without calling it delivered',
  paidRestart.decision === 'confirmed' && paidRestart.order?.supplierStatus === 'not_sent'
);

const alreadyPaid = await attempt({
  existing: order({ paymentStatus: 'paid', status: 'paid', supplierStatus: 'not_sent' }),
});
check(
  'an already confirmed order is not paid again',
  alreadyPaid.result.phase === 'confirmed' && alreadyPaid.creates === 0 && alreadyPaid.initCalls === 0 && alreadyPaid.result.delivered === false
);

const web = await attempt({ platform: 'web' });
check('web does not create an order or open PaymentSheet', web.result.phase === 'web_unavailable' && web.creates === 0 && web.initCalls === 0 && web.presentCalls === 0);

check('a test publishable key is accepted', canUsePublishableKey('pk_test_boulio_example'));
check('a live publishable key is accepted', canUsePublishableKey('pk_live_boulio_example'));
check('a secret key is rejected', !canUsePublishableKey('sk_test_secret') && !canUsePublishableKey('sk_live_secret'));
check('a restricted key is rejected', !canUsePublishableKey('rk_test_secret') && !canUsePublishableKey('rk_live_secret'));
check('a webhook signing secret is rejected', !canUsePublishableKey('whsec_boulio_example'));
check(
  'empty and malformed keys are rejected',
  !canUsePublishableKey('') &&
    !canUsePublishableKey('   ') &&
    !canUsePublishableKey('pk_live') &&
    !canUsePublishableKey('pk_test_') &&
    !canUsePublishableKey('pk_live_') &&
    !canUsePublishableKey('not-a-key')
);
const liveKey = await attempt({
  publishableKey: 'pk_live_boulio_example',
  present: { code: 'Canceled', message: 'Canceled' },
});
check(
  'a live publishable key is not rejected before PaymentSheet',
  liveKey.result.phase === 'canceled' && liveKey.creates === 1 && liveKey.initCalls === 1 && liveKey.presentCalls === 1
);
const blockedKey = await attempt({ publishableKey: 'sk_live_secret' });
check('a secret key does not start payment', blockedKey.result.phase === 'unavailable' && blockedKey.creates === 0);

check('payment text redacts secrets', !redactPaymentText(`secret ${clientSecret} sk_test_abc`).includes(clientSecret) && !redactPaymentText('sk_test_abc').includes('sk_test_'));
check('analytics properties have no payment secrets', !containsSensitivePaymentData(paymentEventProperties({ phase: 'processing', priceUsd: 5.99 })));

const stripeReturn = 'boulio://stripe-redirect';
const stripeCode = 'boulio://safepay?code=not-an-auth-code';
const authUrl = 'https://boulio.app/auth/callback?code=code-sample&type=signup';
check('stripe return is not an authentication callback', !isAuthCallbackUrl(stripeReturn) && !hasAuthPayload(stripeReturn) && isStripePaymentReturnUrl(stripeReturn));
check('stripe redirect with a code is not an authentication payload', !hasAuthPayload(stripeCode) && isStripePaymentReturnUrl(stripeCode));
check('email authentication callback still parses', parseAuthCallback(authUrl).kind === 'code' && isAuthCallbackUrl(authUrl) && !isStripePaymentReturnUrl(authUrl));

const layoutSource = read('src/app/_layout.tsx');
const guard = layoutSource.indexOf('isStripePaymentReturnUrl(url)');
const authGuard = layoutSource.indexOf('hasAuthPayload(url)');
check('payment return is ignored before the authentication callback', guard !== -1 && authGuard !== -1 && guard < authGuard);

const appConfig = read('app.json');
check('google pay stays off and no apple merchant id is invented', appConfig.includes('"enableGooglePay": false') && !appConfig.includes('merchantIdentifier'));
check('development client is configured', appConfig.includes('expo-dev-client') && read('eas.json').includes('"developmentClient": true'));
check('ios bundle identifier is still unset', !appConfig.includes('bundleIdentifier'));

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}

console.log('payment sheet checks passed');
