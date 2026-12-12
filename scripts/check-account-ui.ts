import { readFileSync } from 'node:fs';

import {
  designExampleTransactions,
  groupTransactionsByDate,
  summarizeDataRequest,
  summarizeTopUpOrder,
} from '../src/lib/customerTransactionStatus.ts';
import { maskPhoneNumber } from '../src/lib/maskPhoneNumber.ts';

const account = readFileSync('src/app/account.tsx', 'utf8');
const i18n = readFileSync('src/lib/i18n.ts', 'utf8');
const layout = readFileSync('src/app/_layout.tsx', 'utf8');
const fulfillment = readFileSync('src/lib/fulfillment.ts', 'utf8');
const savedRecipients = readFileSync('src/lib/savedRecipients.ts', 'utf8');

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
  'the account home uses the approved heading and subtitle',
  account.includes("t('account')") &&
    account.includes("t('accountServiceSubtitle')") &&
    i18n.includes("accountServiceSubtitle: 'Jere sèvis ak preferans ou yo.'")
);
check(
  'the five service cards use the approved copy',
  i18n.includes("accountTransactionsTitle: 'Tranzaksyon mwen yo'") &&
    i18n.includes("accountTransactionsDetail: 'Gade acha ak resi mwen yo.'") &&
    i18n.includes("accountContactsTitle: 'Kontak mwen yo'") &&
    i18n.includes("accountContactsDetail: 'Nimewo mwen sove yo.'") &&
    i18n.includes("accountLanguageCardDetail: 'Chwazi lang aplikasyon an.'") &&
    i18n.includes("accountSupportTitle: 'Èd ak sipò'") &&
    i18n.includes("accountSupportDetail: 'Jwenn asistans.'") &&
    i18n.includes("accountPrivacyTitle: 'Konfidansyalite'") &&
    i18n.includes("accountPrivacyDetail: 'Règleman ak kondisyon.'")
);
check(
  'transaction and contact screens use the approved headings',
  i18n.includes("accountTransactionsSubtitle: 'Tout acha ou fè nan Boulio.'") &&
    i18n.includes("accountContactsSubtitle: 'Nimewo ou sove pou voye kredi ak done.'") &&
    i18n.includes("accountSettingsTitle: 'Anviwònman'") &&
    i18n.includes("accountSettingsSubtitle: 'Jere preferans aplikasyon an.'")
);
check(
  'empty states use the approved sentences',
  i18n.includes("accountNoTransactions: 'Ou poko fè okenn tranzaksyon.'") &&
    i18n.includes("accountNoContacts: 'Pa gen moun ki sove ankò.'") &&
    account.includes("t('accountNoTransactions')") &&
    account.includes("t('accountNoContacts')")
);
check(
  'the ordinary account screen does not prompt for sign-in or signup',
  !account.includes("t('signIn'") &&
    !account.includes("t('createAccount'") &&
    !account.includes("t('signUpPrompt'") &&
    !account.includes("t('accountSignedOut'") &&
    !account.includes('/login')
);
check('notification settings stay out of the account screen', !account.includes('notifications') && !account.includes('/notifications'));
check('the account screen still reads the session activity and saved recipients', account.includes('fetchMyActivity') && account.includes('fetchSavedRecipients') && account.includes('deleteSavedRecipient'));
check('saved recipient shortcuts still open the same resend route', account.includes("pathname: '/topup'") && account.includes('recipient: recipientId') && account.includes('section') && account.includes("requestedSection === 'contacts'"));
check('adding a contact uses the existing send flow', account.includes("t('accountAddContact')") && i18n.includes("accountAddContact: 'Ajoute yon kontak'"));
check('there is no address-book import', !account.includes('Contacts.') && !account.includes('expo-contacts'));
check('support still uses the existing email and does not invent a legal url', account.includes('support@boulio.app') && !account.includes('https://') && account.includes("t('accountPrivacyUnavailable')"));
check('language selection still uses the existing persistence helper', account.includes('setLanguage') && account.includes('supportedLanguages'));
check('the app version comes from the Expo config', account.includes('Constants.expoConfig?.version'));
check('design examples are labeled and are not written as customer records', account.includes("t('accountExampleBanner')") && account.includes('__DEV__') && !account.includes('.insert(') && !savedRecipients.includes('example-contact'));
check('the shared header and tabs are unchanged', layout.includes('BrandLogo') && layout.includes("name=\"account\"") && !layout.includes('accountServiceSubtitle'));
check('payment and fulfillment logic is unchanged', fulfillment.includes('export function getTopUpOrderCustomerSummary'));
check('the five languages include the new account copy', i18n.split('accountNoTransactions:').length === 6 && i18n.split('accountAddContact:').length === 6);
check('phone numbers stay masked', maskPhoneNumber('+509 3400 1234') === '•••• 1234' && account.includes('maskPhoneNumber'));

const paidWaiting = summarizeTopUpOrder({ status: 'paid', paymentStatus: 'paid', supplierStatus: 'not_sent', refundedAmountUsd: 0, totalUsd: 10 });
const delivered = summarizeTopUpOrder({ status: 'completed', paymentStatus: 'paid', supplierStatus: 'successful', refundedAmountUsd: 0, totalUsd: 10 });
const processing = summarizeTopUpOrder({ status: 'processing', paymentStatus: 'paid', supplierStatus: 'pending', refundedAmountUsd: 0, totalUsd: 10 });
const failedDelivery = summarizeTopUpOrder({ status: 'failed', paymentStatus: 'paid', supplierStatus: 'failed', refundedAmountUsd: 0, totalUsd: 10 });
const pendingPayment = summarizeTopUpOrder({ status: 'pending_payment', paymentStatus: 'pending', supplierStatus: 'not_sent', refundedAmountUsd: 0, totalUsd: 10 });
const refunded = summarizeTopUpOrder({ status: 'failed', paymentStatus: 'refunded', supplierStatus: 'failed', refundedAmountUsd: 5.99, totalUsd: 5.99 });
const requestPaid = summarizeDataRequest({
  publicStatus: 'paid',
  internalStatus: 'processing',
  paymentStatus: 'paid',
  fulfillmentStatus: 'processing',
});

check('a paid order is not presented as delivered airtime', paidWaiting.card === 'payment_received' && paidWaiting.delivery === 'not_started');
check('a completed supplier delivery is delivery successful', delivered.card === 'delivery_successful' && delivered.payment === 'received');
check('a paid order still at the supplier is delivery processing', processing.card === 'delivery_processing');
check('a failed supplier delivery stays separate from payment received', failedDelivery.card === 'delivery_failed' && failedDelivery.payment === 'received');
check('an unpaid order stays payment pending', pendingPayment.card === 'payment_pending' && pendingPayment.delivery === 'not_started');
check('a refunded order is refunded', refunded.card === 'refunded');
check('a paid data request in fulfillment is delivery processing', requestPaid.card === 'delivery_processing' && requestPaid.payment === 'received');

const now = new Date('2026-12-11T18:00:00Z');
const groups = groupTransactionsByDate(designExampleTransactions(now), now);
check(
  'transactions group into today, yesterday, and an older date',
  groups.map((group) => group.kind).join(',') === 'today,yesterday,date'
);
check('design examples are not real receipt identifiers', designExampleTransactions(now).every((item) => item.reference.startsWith('egzanp-')));

if (failed) {
  console.error(`${failed} account checks failed`);
  process.exit(1);
}

console.log('account checks passed');
