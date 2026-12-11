import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Session } from '@supabase/supabase-js';

import { customerIdentity, customerKindFromSession, payingRelationship } from '../src/lib/customerAnalytics.ts';
import {
  ensureAirtimeCustomerSession,
  isAcceptableCustomerSession,
  shouldCreateGuestSessionForPayment,
  shouldRejectUnconfirmedEmail,
  type GuestSessionClient,
} from '../src/lib/customerSession.ts';
import { isValidHaitiMobilePhone, normalizeHaitiPhoneForFulfillment } from '../src/lib/carrierDetection.ts';
import { normalizeOptionalEmail } from '../src/lib/senderEmail.ts';
import { normalizeSenderPhone } from '../src/lib/senderPhone.ts';
import { orderErrorCode } from '../src/lib/orderErrors.ts';
import { orderCanBeReused, paymentEventProperties } from '../src/lib/topupPaymentSession.ts';
import type { TopUpOrderRecord } from '../src/lib/topupOrders.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const container = 'boulio-guest-checkout-pg';
const guestA = '11111111-1111-4111-8111-111111111111';
const guestB = '22222222-2222-4222-8222-222222222222';
const registered = '33333333-3333-4333-8333-333333333333';
const guestC = '44444444-4444-4444-8444-444444444444';
const guestD = '55555555-5555-4555-8555-555555555555';
const guestE = '66666666-6666-4666-8666-666666666666';
const guestF = '77777777-7777-4777-8777-777777777777';
const interruptedOrder = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const abandonedRetryOrder = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const abandonedLeft = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const abandonedRight = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const abandonedSame = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5';
let failed = 0;

function check(name: string, condition: boolean) {
  if (!condition) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

function read(path: string) {
  return readFileSync(join(root, path), 'utf8');
}

function session(user: { id: string; is_anonymous?: boolean; email_confirmed_at?: string | null; confirmed_at?: string | null }) {
  return { user } as Session;
}

const publicData = read('src/lib/publicData.ts');
const layout = read('src/app/_layout.tsx');
const results = read('src/app/results.tsx');
const topup = read('src/app/topup.tsx');
const orders = read('src/lib/topupOrders.ts');
const requests = read('src/lib/dataRequests.ts');
const auth = read('src/lib/auth.ts');
const analytics = read('src/lib/analytics.ts');
const sheet = read('src/lib/nativePaymentSheet.native.ts');
const compose = read('deploy/self-hosted/docker-compose.yml');

check('browsing products does not create a guest session', !publicData.includes('signInAnonymously') && !publicData.includes('ensureAirtimeCustomerSession'));
check('opening the app does not create a guest session', !layout.includes('ensureAirtimeCustomerSession') && !layout.includes('signInAnonymously'));
check('lottery results do not create a guest session', !results.includes('ensureAirtimeCustomerSession'));
check('guest session starts only after the native payment gate', topup.indexOf('shouldCreateGuestSessionForPayment') < topup.indexOf('ensureAirtimeCustomerSession'));
check('airtime no longer asks for a completed profile', !topup.includes("promptForProfileCompletion('send')") && !orders.includes('assertProfileCompleteForService'));
check('data requests still require a registered profile', requests.includes('assertProfileCompleteForService') && topup.includes('isRegisteredCustomer'));
check('history is not queried by sender phone', !orders.includes(".eq('sender_phone'") && !read('src/lib/savedRecipients.ts').includes('sender_phone') && !read('src/lib/activity.ts').includes('sender_phone'));
check('email callback still rejects an unconfirmed session', auth.includes('!isEmailVerified(data.session)') && auth.includes('await supabase.auth.signOut()'));
check('analytics identity has no contact fields', !analytics.includes('sender_phone') && !analytics.includes('client_secret') && !analytics.includes('email'));
check('payment sheet implementation is unchanged in kind', sheet.includes('initPaymentSheet') && sheet.includes('presentPaymentSheet') && !sheet.includes('customerId'));
check('anonymous authentication stays off unless an operator enables it', compose.includes('ENABLE_ANONYMOUS_USERS:-false') && compose.includes('GOTRUE_RATE_LIMIT_ANONYMOUS_USERS: "30"') && !compose.includes('GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED: "true"'));

check('web payment does not create a guest', !shouldCreateGuestSessionForPayment('web') && shouldCreateGuestSessionForPayment('ios') && shouldCreateGuestSessionForPayment('android'));
check('a United States sender becomes E.164', normalizeSenderPhone('US', '(555) 123-4567') === '+15551234567');
check('a Haiti sender becomes E.164', normalizeSenderPhone('HT', '37 12 34 56') === '+50937123456');
check('a short sender phone is rejected', normalizeSenderPhone('US', '555') === null);
check('sender email is optional', normalizeOptionalEmail('  ') .ok && normalizeOptionalEmail('  ').email === null);
check('sender email is normalized', normalizeOptionalEmail('Ada@Example.com').email === 'ada@example.com');
check('a broken sender email is rejected', !normalizeOptionalEmail('not-an-email').ok);
check('Haiti recipient validation is unchanged', normalizeHaitiPhoneForFulfillment('+509 37 12 34 56') === '50937123456' && !isValidHaitiMobilePhone('5551234567'));

const anonymous = session({ id: guestA, is_anonymous: true });
const confirmed = session({ id: registered, is_anonymous: false, email_confirmed_at: '2026-12-09T00:00:00Z' });
const unconfirmed = session({ id: registered, is_anonymous: false, email_confirmed_at: null });
check('anonymous session is accepted', isAcceptableCustomerSession(anonymous));
check('confirmed email session is accepted', isAcceptableCustomerSession(confirmed));
check('unconfirmed email session is rejected', !isAcceptableCustomerSession(unconfirmed) && shouldRejectUnconfirmedEmail(unconfirmed));

let anonymousCreates = 0;
let held: Session | null = null;
const releaseGate = deferred();
const concurrentClient: GuestSessionClient = {
  getSession: async () => held,
  signInAnonymously: async () => {
    anonymousCreates += 1;
    await releaseGate.promise;
    held = anonymous;
    return anonymous;
  },
  signOut: async () => {
    held = null;
  },
};
const firstGuest = ensureAirtimeCustomerSession(concurrentClient);
const secondGuest = ensureAirtimeCustomerSession(concurrentClient);
releaseGate.resolve();
const [firstSession, secondSession] = await Promise.all([firstGuest, secondGuest]);
check('concurrent guest setup creates one identity', anonymousCreates === 1 && firstSession.user.id === guestA && secondSession.user.id === guestA);

const repeat = await ensureAirtimeCustomerSession(concurrentClient);
check('the same device reuses the guest session', anonymousCreates === 1 && repeat.user.id === guestA);

let replacedAnonymous = false;
let rejected = false;
try {
  await ensureAirtimeCustomerSession({
    getSession: async () => unconfirmed,
    signInAnonymously: async () => {
      replacedAnonymous = true;
      return anonymous;
    },
    signOut: async () => undefined,
  });
} catch (error) {
  rejected = error instanceof Error && error.message === 'EMAIL_NOT_CONFIRMED';
}
check('an unconfirmed email session is not replaced by a guest', rejected && !replacedAnonymous);

const identity = customerIdentity({ userId: guestA, customerKind: customerKindFromSession(true) });
const event = paymentEventProperties({ phase: 'confirmed', priceUsd: 5.99, customerKind: 'guest', payingRelationship: payingRelationship(1) });
const eventText = JSON.stringify({ identity, event });
check(
  'analytics uses the internal id and omits contact and payment secrets',
  identity.distinctId === guestA &&
    identity.properties.customer_kind === 'guest' &&
    !('email' in identity.properties) &&
    event.customer_kind === 'guest' &&
    event.paying_relationship === 'first' &&
    !eventText.includes('+1555') &&
    !eventText.includes('client_secret') &&
    !eventText.includes('@')
);
check('a second paid order is a returning customer', payingRelationship(2) === 'returning');
check('order errors stay coded', orderErrorCode('ERROR: UNPAID_ORDER_LIMIT') === 'UNPAID_ORDER_LIMIT');

const reusable = {
  id: 'order',
  productId: 'product',
  recipientPhone: '50937123456',
  senderPhone: '+15551234567',
  senderEmail: null,
  status: 'pending_payment',
  paymentStatus: 'unpaid',
} as TopUpOrderRecord;
check(
  'the same guest purchase retries the unpaid order',
  orderCanBeReused(reusable, { productId: 'product', recipientPhone: '50937123456', senderPhone: '+15551234567', senderEmail: null })
);
check(
  'a different sender does not reuse another order',
  !orderCanBeReused(reusable, { productId: 'product', recipientPhone: '50937123456', senderPhone: '+15557654321', senderEmail: null })
);

await runDatabaseChecks();

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log('guest checkout checks passed');

function deferred() {
  let resolve = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function runDatabaseChecks() {
  spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  const started = spawnSync(
    'docker',
    ['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=sandbox', '-e', 'POSTGRES_DB=boulio_sandbox', 'postgres:17-alpine'],
    { encoding: 'utf8' }
  );
  if (started.status !== 0) {
    check('isolated database started', false);
    return;
  }

  try {
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const probe = psql('select 1');
      if (probe.status === 0 && probe.stdout.trim() === '1') {
        ready = true;
        break;
      }
      await delay(250);
    }
    check('isolated database accepted connections', ready);
    if (!ready) {
      return;
    }

    const bootstrap = spawnSync(
      'docker',
      ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-q'],
      { input: readFileSync(join(root, 'supabase/tests/standalone_postgres_bootstrap.sql')), encoding: 'utf8' }
    );
    if (bootstrap.status !== 0) {
      console.error(bootstrap.stderr);
      check('auth test bootstrap', false);
      return;
    }

    const migrations = spawnSync('bash', ['-lc', 'ls supabase/migrations/*.sql | sort'], { cwd: root, encoding: 'utf8' });
    for (const file of migrations.stdout.trim().split('\n')) {
      const applied = spawnSync(
        'docker',
        ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-q'],
        { input: readFileSync(join(root, file)), encoding: 'utf8' }
      );
      if (applied.status !== 0) {
        console.error(applied.stderr);
        check(`migration ${file}`, false);
        return;
      }
    }
    check('guest checkout migration applies', true);

    const jwt = psql(`
      create or replace function auth.jwt()
      returns jsonb language sql stable as $$
        select jsonb_build_object(
          'sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
          'role', nullif(current_setting('request.jwt.claim.role', true), ''),
          'is_anonymous', nullif(current_setting('request.jwt.claim.is_anonymous', true), '')
        );
      $$;
      insert into auth.users (id) values ('${guestA}'), ('${guestB}'), ('${registered}');
    `);
    check('guest fixtures installed', jwt.status === 0);

    const productId = psql("select id from public.topup_products where name = 'Natcom Airtime $5' limit 1").stdout.trim();
    check('catalog product is available', productId.length > 0);

    const first = createOrder(guestA, productId, '+15551234567', 'ada@example.com', 'Manman');
    const second = createOrder(guestA, productId, '+15551234567', null, null);
    const third = createOrder(guestA, productId, '+15145550123', null, '');
    const fourth = createOrder(guestA, productId, '+15551234567', null, null);
    check('first guest order stores normalized contact', first.ok && first.senderPhone === '+15551234567' && first.senderEmail === 'ada@example.com' && first.recipientName === 'Manman' && first.verifiedAt === '');
    check('recipient name and sender email are optional', second.ok && second.recipientName === '' && second.senderEmail === '');
    check('a third unpaid order is allowed', third.ok);
    check('the fourth unpaid order is rejected', !fourth.ok && fourth.error.includes('UNPAID_ORDER_LIMIT'));

    const visible = asUser(guestA, 'select count(*) from public.topup_orders');
    const hidden = asUser(guestB, 'select count(*) from public.topup_orders');
    const recipients = asUser(guestB, 'select count(*) from public.saved_recipients');
    check('the same device can read its own orders', lastLine(visible.stdout) === '3');
    check('a new device cannot read another customer', lastLine(hidden.stdout) === '0' && lastLine(recipients.stdout) === '0');

    const samePhone = psql("select count(distinct user_id) from public.topup_orders where sender_phone = '+15551234567'");
    const uniquePhoneIndex = psql("select count(*) from pg_indexes where schemaname = 'public' and indexdef ilike '%unique%' and indexdef ilike '%sender_phone%'");
    check('the same unverified sender phone can belong to one customer more than once', samePhone.stdout.trim() === '1');
    const otherCustomer = createOrder(guestB, productId, '+15551234567', null, null);
    const sharedPhone = psql("select count(distinct user_id) from public.topup_orders where sender_phone = '+15551234567'");
    check('two customers can enter the same sender phone', otherCustomer.ok && sharedPhone.stdout.trim() === '2' && uniquePhoneIndex.stdout.trim() === '0');

    const aged = psql(`
      update public.topup_orders
      set created_at = now() - interval '48 hours',
          stripe_payment_intent_id = null,
          stripe_checkout_session_id = null
      where user_id = '${guestA}';
    `);
    const afterAbandon = createOrder(guestA, productId, '+15557654321', null, null);
    const stillThere = psql(`select count(*) from public.topup_orders where user_id = '${guestA}'`);
    check('abandoned orders remain but do not block a new order', aged.status === 0 && afterAbandon.ok && Number(stillThere.stdout.trim()) >= 4);

    const pinned = psql(`
      update public.topup_orders
      set stripe_payment_intent_id = 'pi_unresolved_guest',
          payment_status = 'unpaid',
          status = 'pending_payment',
          created_at = now() - interval '48 hours'
      where id = '${afterAbandon.id}';
    `);
    const beforePin = psql(`select payment_status || '|' || stripe_payment_intent_id from public.topup_orders where id = '${afterAbandon.id}'`).stdout.trim();
    createOrder(guestB, productId, '+15550001111', null, null);
    const afterPin = psql(`select payment_status || '|' || stripe_payment_intent_id from public.topup_orders where id = '${afterAbandon.id}'`).stdout.trim();
    check('an unresolved Stripe payment is not expired or discarded', pinned.status === 0 && beforePin === 'unpaid|pi_unresolved_guest' && afterPin === beforePin);

    const narrowed = psql("update public.service_limits set limit_value = 1 where limit_key = 'max_unresolved_unpaid_topup_orders'");
    const openForB = psql(`select public.topup_unresolved_unpaid_count('${guestB}')`);
    check('server limit can be changed without an app release', narrowed.status === 0);
    const blocked = createOrder(guestB, productId, '+15550002222', null, null);
    const retryVisible = asUser(guestB, 'select count(*) from public.topup_orders');
    check(
      'an existing order stays readable at the unpaid limit',
      blocked.error.includes('UNPAID_ORDER_LIMIT') && Number(lastLine(retryVisible.stdout)) >= 1 && Number(lastLine(openForB.stdout)) >= 1
    );
    psql("update public.service_limits set limit_value = 3 where limit_key = 'max_unresolved_unpaid_topup_orders'");

    const registeredProfile = asUser(registered, `
      select set_config('request.jwt.claim.is_anonymous', 'false', true);
      insert into public.profiles (user_id, full_name, email)
      values ('${registered}', 'Marie Jean', 'marie@example.com');
    `);
    const registeredOrder = createOrder(registered, productId, '+33612345678', null, 'Marie');
    const legacy = psql(`
      insert into public.topup_orders (
        user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status
      ) values (
        '${registered}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000000', 'Legacy',
        5.00, 0.99, 5.99, 'paid', 'paid'
      );
    `);
    const legacyVisible = asUser(registered, "select count(*) from public.topup_orders where sender_phone is null");
    check('a registered customer can order without a new identity', registeredProfile.status === 0 && registeredOrder.ok && registeredOrder.userId === registered);
    check('an older order without sender contact remains readable', legacy.status === 0 && lastLine(legacyVisible.stdout) === '1');

    const guestProfile = asUser(guestA, `
      select set_config('request.jwt.claim.is_anonymous', 'true', false);
      insert into public.profiles (user_id, full_name, email)
      values ('${guestA}', 'Guest', 'guest@example.com');
    `);
    const guestProfiles = psql(`select count(*) from public.profiles where user_id = '${guestA}'`);
    check('an anonymous customer cannot create a profile', guestProfile.status !== 0 && guestProfile.stderr.includes('PROFILE_NOT_AVAILABLE_FOR_GUEST') && guestProfiles.stdout.trim() === '0');

    const paymentUpdate = psql(`
      select set_config('request.jwt.claim.role', 'authenticated', false);
      update public.topup_orders set payment_status = 'paid' where user_id = '${guestA}';
    `);
    const verificationUpdate = psql(`
      select set_config('request.jwt.claim.role', 'authenticated', false);
      update public.topup_orders set sender_phone_verified_at = now() where user_id = '${guestA}';
    `);
    const ownerUpdate = asUser(guestA, `
      with updated as (
        update public.topup_orders set supplier_status = 'successful' where user_id = '${guestA}' returning id
      )
      select count(*) from updated;
    `);
    check('authenticated role cannot change payment status', paymentUpdate.status !== 0);
    check('authenticated role cannot set phone verification', verificationUpdate.status !== 0 && verificationUpdate.stderr.includes('protected fields'));
    check('the customer role cannot update supplier status', ownerUpdate.status === 0 && lastLine(ownerUpdate.stdout) === '0');

    const anonCreate = psql(`
      set role anon;
      select public.create_topup_order('${productId}', '50937000000', null, '+15551234567', null);
    `);
    check('the public role cannot create an order', anonCreate.status !== 0);

    const invalidPhone = createOrder(registered, productId, '123', null, null);
    check('the server rejects an invalid sender phone', !invalidPhone.ok && invalidPhone.error.includes('SENDER_PHONE_INVALID'));

    const metrics = psql('select paying_customers, first_time_paying_customers, returning_paying_customers, unverified_phone_contact_estimate from public.topup_business_metrics()');
    const metricsDenied = asUser(guestA, 'select * from public.topup_business_metrics()');
    check('business metrics are service-side and do not expose a phone key to customers', metrics.status === 0 && metricsDenied.status !== 0);

    const countingSql = `select public.topup_unresolved_unpaid_count('${guestA}')`;
    const beforeParallel = Number(psql(countingSql).stdout.trim());
    psql(`update public.service_limits set limit_value = ${beforeParallel + 1} where limit_key = 'max_unresolved_unpaid_topup_orders'`);
    const parallel = await Promise.all([
      createOrderAsync(guestA, productId, '+15558880001'),
      createOrderAsync(guestA, productId, '+15558880002'),
    ]);
    const afterParallel = Number(psql(countingSql).stdout.trim());
    check(
      'concurrent creates stop at one additional unpaid order',
      parallel.filter((result) => result.ok).length === 1 && afterParallel === beforeParallel + 1
    );

    psql("update public.service_limits set limit_value = 3 where limit_key = 'max_unresolved_unpaid_topup_orders'");
    psql(`
      insert into auth.users (id) values
        ('${guestC}'), ('${guestD}'), ('${guestE}'), ('${guestF}');
      insert into public.topup_orders (
        id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status, sender_phone,
        created_at, checkout_claim_status, checkout_attempt, stripe_checkout_idempotency_key,
        checkout_attempt_started_at
      ) values (
        '${interruptedOrder}', '${guestC}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000099', 'Interrupted',
        5.00, 0.99, 5.99, 'pending_payment', 'unpaid', '+15551230001',
        now() - interval '48 hours', 'creating', 1, 'boulio_interrupted',
        now() - interval '30 hours'
      );
    `);
    const interruptedSecond = createOrder(guestC, productId, '+15551230002', null, null);
    const interruptedThird = createOrder(guestC, productId, '+15551230003', null, null);
    const interruptedFourth = createOrder(guestC, productId, '+15551230004', null, null);
    const directInsert = asUser(guestC, `
      insert into public.topup_orders (
        user_id, product_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, sender_phone,
        created_at, checkout_claim_status, stripe_checkout_idempotency_key, checkout_attempt
      ) values (
        '${guestC}', '${productId}', 'Digicel', 'airtime', 'Forged', '50937000099', 'Forged',
        0.01, 0.01, 0.02, '+15551230005',
        now() - interval '48 hours', 'creating', 'client-forged', 9
      );
    `);
    const interruptedBefore = psql(`
      select coalesce(stripe_payment_intent_id, '') || '|' || stripe_checkout_idempotency_key || '|' || checkout_claim_status
      from public.topup_orders where id = '${interruptedOrder}'
    `).stdout.trim();
    const interruptedClaim = claimCheckout(interruptedOrder, guestC);
    const interruptedAfter = psql(`
      select coalesce(stripe_payment_intent_id, '') || '|' || stripe_checkout_idempotency_key || '|' || checkout_claim_status
      from public.topup_orders where id = '${interruptedOrder}'
    `).stdout.trim();
    check('an interrupted Stripe attempt without a PaymentIntent still counts', interruptedSecond.ok && interruptedThird.ok && !interruptedFourth.ok && interruptedFourth.error.includes('UNPAID_ORDER_LIMIT'));
    check('a direct insert cannot add another unpaid order', directInsert.status !== 0 && directInsert.stderr.includes('UNPAID_ORDER_LIMIT'));
    check(
      'an old creating attempt is reconciled instead of treated as abandoned',
      interruptedClaim.ok && interruptedClaim.result === 'reconcile_attempt' && interruptedBefore === '|boulio_interrupted|creating' && interruptedAfter === interruptedBefore
    );

    const retryTarget = interruptedSecond.id;
    const firstAttempt = claimCheckout(retryTarget, guestC);
    const secondAttempt = claimCheckout(retryTarget, guestC);
    check(
      'a counted unpaid order can still start and resume payment',
      firstAttempt.ok && firstAttempt.result === 'create' && secondAttempt.ok && secondAttempt.result === 'resume' && firstAttempt.key !== '' && firstAttempt.key === secondAttempt.key
    );

    const forged = asUser(guestF, `
      with inserted as (
        insert into public.topup_orders (
          user_id, product_id, carrier, product_type, product_name, recipient_phone, recipient_name,
          amount_usd, service_fee_usd, total_usd, sender_phone,
          created_at, checkout_claim_status, stripe_checkout_idempotency_key, checkout_attempt
        ) values (
          '${guestF}', '${productId}', 'Digicel', 'airtime', 'Forged', '50937000099', 'Forged',
          0.01, 0.01, 0.02, '+15551230006',
          now() - interval '48 hours', 'creating', 'client-forged', 9
        )
        returning checkout_claim_status, stripe_checkout_idempotency_key, checkout_attempt, total_usd, created_at, carrier
      )
      select checkout_claim_status || '|' || coalesce(stripe_checkout_idempotency_key, '') || '|' || checkout_attempt::text || '|' || case when total_usd = 5.99 then 'yes' else 'no' end || '|' || case when created_at > now() - interval '5 minutes' then 'yes' else 'no' end || '|' || carrier
      from inserted;
    `);
    check('a direct insert cannot forge an abandoned or in-progress claim', lastLine(forged.stdout) === 'idle||0|yes|yes|Natcom');

    const clientClaimUpdate = asUser(guestF, `
      with updated as (
        update public.topup_orders
        set checkout_claim_status = 'creating',
            stripe_checkout_idempotency_key = 'client-key',
            checkout_attempt_started_at = now(),
            checkout_attempt = 4,
            created_at = now() - interval '48 hours'
        where user_id = '${guestF}'
        returning id
      )
      select count(*) from updated;
    `);
    const ownerClaimUpdate = psql(`
      select set_config('request.jwt.claim.sub', '${guestF}', false);
      select set_config('request.jwt.claim.role', 'authenticated', false);
      update public.topup_orders
      set checkout_claim_status = 'creating',
          stripe_checkout_idempotency_key = 'client-key',
          checkout_attempt_started_at = now()
      where user_id = '${guestF}';
    `);
    const claimFields = psql(`
      select checkout_claim_status || '|' || coalesce(stripe_checkout_idempotency_key, '') || '|' || checkout_attempt::text
      from public.topup_orders where user_id = '${guestF}'
    `).stdout.trim();
    check('the customer role cannot change checkout claim fields', clientClaimUpdate.status === 0 && lastLine(clientClaimUpdate.stdout) === '0');
    check('authenticated role cannot change checkout claim fields', ownerClaimUpdate.status !== 0 && ownerClaimUpdate.stderr.includes('protected fields') && claimFields === 'idle||0');

    psql(`
      insert into public.topup_orders (
        id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status,
        created_at, checkout_claim_status
      ) values (
        '${abandonedRetryOrder}', '${guestD}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000099', 'Retry',
        5.00, 0.99, 5.99, 'pending_payment', 'unpaid',
        now() - interval '48 hours', 'idle'
      );
    `);
    const abandonedRetry = claimCheckout(abandonedRetryOrder, guestD);
    const afterAbandonedRetry = createOrder(guestD, productId, '+15551230007', null, null);
    check(
      'an abandoned order can be paid again while the customer is under the limit',
      abandonedRetry.ok && abandonedRetry.result === 'create' && afterAbandonedRetry.ok
    );

    psql(`
      insert into public.topup_orders (
        id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status,
        created_at, checkout_claim_status
      ) values
      (
        '${abandonedLeft}', '${guestE}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000099', 'Left',
        5.00, 0.99, 5.99, 'pending_payment', 'unpaid',
        now() - interval '48 hours', 'idle'
      ),
      (
        '${abandonedRight}', '${guestE}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000099', 'Right',
        5.00, 0.99, 5.99, 'pending_payment', 'unpaid',
        now() - interval '48 hours', 'idle'
      );
    `);
    psql("update public.service_limits set limit_value = 1 where limit_key = 'max_unresolved_unpaid_topup_orders'");
    const [leftClaim, rightClaim] = await Promise.all([
      claimCheckoutAsync(abandonedLeft, guestE),
      claimCheckoutAsync(abandonedRight, guestE),
    ]);
    const startedClaims = [leftClaim, rightClaim].filter((result) => result.ok && result.result === 'create');
    const refusedClaims = [leftClaim, rightClaim].filter((result) => !result.ok && result.error.includes('UNPAID_ORDER_LIMIT'));
    const creatingCount = psql(`
      select count(*) from public.topup_orders
      where user_id = '${guestE}' and checkout_claim_status = 'creating'
    `).stdout.trim();
    check(
      'concurrent payment on abandoned orders opens only one attempt',
      startedClaims.length === 1 && refusedClaims.length === 1 && creatingCount === '1'
    );

    psql("update public.service_limits set limit_value = 3 where limit_key = 'max_unresolved_unpaid_topup_orders'");
    psql(`
      insert into public.topup_orders (
        id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status,
        created_at, checkout_claim_status
      ) values (
        '${abandonedSame}', '${guestD}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000099', 'Same',
        5.00, 0.99, 5.99, 'pending_payment', 'unpaid',
        now() - interval '48 hours', 'idle'
      );
    `);
    const [sameFirst, sameSecond] = await Promise.all([
      claimCheckoutAsync(abandonedSame, guestD),
      claimCheckoutAsync(abandonedSame, guestD),
    ]);
    const sameKeys = [sameFirst, sameSecond].map((result) => result.key).filter((key) => key !== '');
    check(
      'concurrent claims on one abandoned order share one payment attempt',
      sameFirst.ok && sameSecond.ok && sameKeys.length === 2 && sameKeys[0] === sameKeys[1] && [sameFirst.result, sameSecond.result].sort().join(',') === 'create,resume'
    );

    const cappedAbandoned = psql(`
      insert into public.topup_orders (
        id, user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status,
        created_at, checkout_claim_status
      ) values (
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6', '${guestC}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000099', 'Capped',
        5.00, 0.99, 5.99, 'pending_payment', 'unpaid',
        now() - interval '48 hours', 'idle'
      );
    `);
    const overCapClaim = claimCheckout('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6', guestC);
    const cappedState = psql(`
      select checkout_claim_status || '|' || coalesce(stripe_checkout_idempotency_key, '') || '|' || coalesce(stripe_payment_intent_id, '')
      from public.topup_orders where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6'
    `).stdout.trim();
    check(
      'an abandoned order cannot start a payment while three unresolved orders remain',
      cappedAbandoned.status === 0 && !overCapClaim.ok && overCapClaim.error.includes('UNPAID_ORDER_LIMIT') && cappedState === 'idle||'
    );

    const anonCount = psql(`
      set role anon;
      select public.topup_unresolved_unpaid_count('${guestC}');
    `);
    check('the public role cannot read the unpaid-order count', anonCount.status !== 0);
  } finally {
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  }
}

function createOrder(userId: string, productId: string, senderPhone: string, senderEmail: string | null, recipientName: string | null) {
  const email = senderEmail === null ? 'null' : `'${senderEmail}'`;
  const name = recipientName === null ? 'null' : `'${recipientName}'`;
  const result = asUser(userId, `
    select sender_phone || '|' || coalesce(sender_email, '') || '|' || recipient_name || '|' || coalesce(sender_phone_verified_at::text, '') || '|' || user_id::text || '|' || id::text
    from public.create_topup_order('${productId}', '50940000099', ${name}, '${senderPhone}', ${email});
  `);
  if (result.status !== 0) {
    return { ok: false, error: result.stderr, id: '', senderPhone: '', senderEmail: '', recipientName: '', verifiedAt: '', userId: '' };
  }
  const [phone, emailOut, recipient, verifiedAt, owner, id] = lastLine(result.stdout).split('|');
  return { ok: true, error: '', senderPhone: phone, senderEmail: emailOut, recipientName: recipient, verifiedAt, userId: owner, id };
}

function claimCheckout(orderId: string, userId: string) {
  const result = psql(`
    with claim as (
      select public.claim_topup_checkout('${orderId}', '${userId}') as body
    )
    select body->>'result' || '|' || coalesce(body->>'idempotency_key', '') from claim;
  `);
  if (result.status !== 0) {
    return { ok: false, result: '', key: '', error: result.stderr };
  }
  const [claimResult, key] = lastLine(result.stdout).split('|');
  return { ok: true, result: claimResult, key, error: '' };
}

function claimCheckoutAsync(orderId: string, userId: string) {
  return new Promise<{ ok: boolean; result: string; key: string; error: string }>((resolve) => {
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-tA'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('close', (status) => {
      if (status !== 0) {
        resolve({ ok: false, result: '', key: '', error: stderr });
        return;
      }
      const [claimResult, key] = lastLine(stdout).split('|');
      resolve({ ok: true, result: claimResult, key, error: '' });
    });
    child.stdin.write(`
      with claim as (
        select public.claim_topup_checkout('${orderId}', '${userId}') as body
      )
      select body->>'result' || '|' || coalesce(body->>'idempotency_key', '') from claim;
    `);
    child.stdin.end();
  });
}

function createOrderAsync(userId: string, productId: string, senderPhone: string) {
  return new Promise<ReturnType<typeof createOrder>>((resolve) => {
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-tA'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('close', (status) => {
      if (status !== 0) {
        resolve({ ok: false, error: stderr, id: '', senderPhone: '', senderEmail: '', recipientName: '', verifiedAt: '', userId: '' });
        return;
      }
      const [phone, emailOut, recipient, verifiedAt, owner, id] = lastLine(stdout).split('|');
      resolve({ ok: true, error: '', senderPhone: phone, senderEmail: emailOut, recipientName: recipient, verifiedAt, userId: owner, id });
    });
    child.stdin.write(`
      do $$ begin
        perform set_config('request.jwt.claim.sub', '${userId}', false);
        perform set_config('request.jwt.claim.role', 'authenticated', false);
      end $$;
      set role authenticated;
      select sender_phone || '|' || coalesce(sender_email, '') || '|' || recipient_name || '|' || coalesce(sender_phone_verified_at::text, '') || '|' || user_id::text || '|' || id::text
      from public.create_topup_order('${productId}', '50940000099', null, '${senderPhone}', null);
    `);
    child.stdin.end();
  });
}

function asUser(userId: string, sql: string) {
  return psql(`
    do $$ begin
      perform set_config('request.jwt.claim.sub', '${userId}', false);
      perform set_config('request.jwt.claim.role', 'authenticated', false);
    end $$;
    set role authenticated;
    ${sql}
  `);
}

function lastLine(value: string) {
  return value.trim().split('\n').filter(Boolean).at(-1) ?? '';
}

function psql(sql: string) {
  return spawnSync(
    'docker',
    ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-tA'],
    { input: sql, encoding: 'utf8' }
  );
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
