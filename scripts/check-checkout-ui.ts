import { readFileSync } from 'node:fs';

const topup = readFileSync('src/app/topup.tsx', 'utf8');
const senderPhone = readFileSync('src/components/SenderPhoneField.tsx', 'utf8');
const carrier = readFileSync('src/components/CarrierChoice.tsx', 'utf8');
const amounts = readFileSync('src/components/TopUpAmountCard.tsx', 'utf8');

let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

check('step one asks what to send', topup.includes("serviceTitle: 'Kisa ou vle voye?'"));
check('phone credit and data cards keep their Haitian copy', topup.includes("airtimeTitle: 'Kredi telefòn'") && topup.includes("airtimeDescription: 'Voye kredi pou apèl ak mesaj.'") && topup.includes("dataTitle: 'Pake entènèt'") && topup.includes("dataDescription: 'Achte yon pake done.'"));
check('service cards use outline icons and a selected surface', topup.includes("android: 'smartphone'") && topup.includes("android: 'wifi'") && topup.includes('Colors.light.primarySoft'));
check('step two is information for sender and recipient', topup.includes("recipientTitle: 'Enfòmasyon'") && topup.includes("senderSection: 'Moun k ap voye a'") && topup.includes("recipientSection: 'Moun k ap resevwa a'"));
check('recipient numbers stay on the Haiti prefix', topup.includes('withHaitiPrefix') && topup.includes('+509'));
check('checkout does not show an email field', !topup.includes('keyboardType="email-address"') && !topup.includes('name@email.com'));
check('a blank email does not block payment', !topup.includes('!senderEmailValid') && topup.includes('senderEmail: checkoutSenderEmail'));
check('carrier cards and mismatch confirmation remain', topup.includes("carrierSection: 'Chwazi konpayi a'") && topup.includes('hasUnresolvedCarrierMismatch') && topup.includes('setSendCarrierConfirmation') && carrier.includes('Colors.light.digicel') && carrier.includes('Colors.light.natcom'));
check('step three uses the catalog amount heading', topup.includes("amountTitle: 'Chwazi kantite a'"));
check('product cards use catalog benefit and price', amounts.includes('getRecipientReceivesLabel') && amounts.includes('product.totalUsd') && !topup.includes('647.21') && !topup.includes('5.99'));
check('step four reviews and pays without an email row', topup.includes("reviewTitle: 'Revize epi peye'") && topup.includes("continueToPayment: 'Peye kounye a'") && topup.includes('copy.youPay') && !topup.includes('senderEmail: t('));
check('payment still uses the existing sheet flow', topup.includes('runTopUpPayment') && topup.includes('createPaymentForTopUpOrder') && topup.includes('beginPaymentAttempt'));
check('the four steps stay in order', topup.includes('setSendStep(2)') && topup.includes('setSendStep(3)') && topup.includes('setSendStep(4)'));
check('the country selector shows a dropdown chevron', senderPhone.includes("android: 'expand_more'") && senderPhone.includes("ios: 'chevron.down'"));
check('the sender phone field can shrink on a narrow screen', senderPhone.includes('minWidth: 0') && senderPhone.includes('flexShrink: 1') && senderPhone.includes('minHeight: Layout.minTouchTarget'));
check('step two uses tighter spacing', topup.includes('stepTwoStack') && topup.includes('gap: Spacing.xs'));

if (failed > 0) {
  console.error(`${failed} checkout checks failed`);
  process.exit(1);
}

console.log('checkout checks passed');
