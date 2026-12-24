import { readFileSync } from 'node:fs';

import { maskPhoneNumber } from '../src/lib/maskPhoneNumber.ts';

const home = readFileSync('src/app/index.tsx', 'utf8');
const topup = readFileSync('src/app/topup.tsx', 'utf8');
const account = readFileSync('src/app/account.tsx', 'utf8');
const layout = readFileSync('src/app/_layout.tsx', 'utf8');

let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

check('Haitian morning greeting', home.includes("greeting: 'Bonjou!'"));
check('returning visit greets with Byenveni ankò', home.includes("returningGreeting: 'Byenveni ankò!'"));
check('English greeting preserved', home.includes("greeting: 'Hello!'") && home.includes("returningGreeting: 'Welcome back!'"));
check('French greeting preserved', home.includes("greeting: 'Bonjour !'") && home.includes("returningGreeting: 'Bon retour !'"));
check('Spanish greeting preserved', home.includes("greeting: '¡Hola!'"));
check('Portuguese greeting preserved', home.includes("greeting: 'Olá!'"));
check('Haitian greeting uses local time', home.includes('new Date().getHours()') && home.includes('localHour >= 12') && home.includes("'Bonswa!'") && home.includes('{greeting}'));
check('Haitian service cards keep the approved copy', home.includes("title: 'Voye minit'") && home.includes("description: 'Digicel ak Natcom'") && home.includes("title: 'Rezilta bolèt'") && home.includes("description: 'Gade nimewo ki soti yo.'"));
check('service cards keep their routes', home.includes("pathname: '/topup', params: { mode: 'airtime' }") && home.includes("router.push('/results')"));
check('service cards use outline icons on the soft surface', home.includes("android: 'smartphone'") && home.includes("android: 'format_list_numbered'") && home.includes('Colors.light.surfaceMuted'));
check('returning section uses saved recipients only', home.includes('fetchSavedRecipients()') && home.includes('hasSavedRecipients') && !home.includes('Manman') && !home.includes('Frè'));
check('phone numbers are masked', home.includes('maskPhoneNumber(recipient.phoneNumber)') && maskPhoneNumber('+509 34 12 34 56') === '•••• 3456' && maskPhoneNumber('12') === '••••');
check('send again opens the existing airtime recipient flow', home.includes("params: { mode: 'airtime', recipient: recipient.id }") && topup.includes('requestedRecipientId') && topup.includes('selectSendRecipient(recipient)') && topup.includes('setSendStep(2)'));
check('see all opens the existing contacts section', home.includes("pathname: '/account', params: { section: 'contacts' }") && account.includes("requestedSection === 'contacts'"));
check('home does not add a sign-in action', !home.includes('signIn') && !home.includes('/login'));
check('payment guard no longer requires an email address', topup.includes('disabled={sendSubmitting || !selectedSendProduct || sendCheckoutBlocked || !senderPhoneValid || !sendPhoneValid || !confirmedSendCarrier || carrierMismatch || unresolvedSendCarrierMismatch}'));
check('tab routes stay on the approved four destinations', layout.includes("ios: 'house'") && layout.includes("ios: 'iphone'") && layout.includes("ios: 'list.number'") && layout.includes("ios: 'person.circle'"));

if (failed > 0) {
  console.error(`${failed} home screen checks failed`);
  process.exit(1);
}

console.log('home screen checks passed');

if (!layout.includes('name="business/invite" options={{ href: null }}')) {
  throw new Error('Invitation route must be hidden from tabs');
}
console.log('PASS invitation route hidden');
