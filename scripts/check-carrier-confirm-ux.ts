import { readFileSync } from 'node:fs';
import {
  carrierConfirmationBinding,
  detectHaitiCarrierFromPhone,
  hasUnresolvedCarrierMismatch,
  isCarrierSelectionConfirmed,
} from '../src/lib/carrierDetection.ts';

const topup = readFileSync('src/app/topup.tsx', 'utf8');
let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

function canContinue(input: {
  phone: string;
  selectedCarrier: 'Digicel' | 'Natcom' | null;
  confirmation: ReturnType<typeof carrierConfirmationBinding>;
  senderValid?: boolean;
  recipientValid?: boolean;
}) {
  const senderValid = input.senderValid !== false;
  const recipientValid = input.recipientValid !== false;
  const confirmed = isCarrierSelectionConfirmed({
    phone: input.phone,
    selectedCarrier: input.selectedCarrier,
    confirmation: input.confirmation,
  });
  const unresolved = hasUnresolvedCarrierMismatch({
    phone: input.phone,
    selectedCarrier: input.selectedCarrier,
    confirmation: input.confirmation,
  });
  return (
    senderValid &&
    recipientValid &&
    Boolean(input.selectedCarrier) &&
    confirmed &&
    !unresolved
  );
}

const digicelPhone = '50937123456';
const natcomPhone = '50940123456';
const unknownishPhone = '50948123456'; // still allocated in blocks; use null detection path via empty invalid and manual select

check('Digicel auto-detects for known Digicel block', detectHaitiCarrierFromPhone(digicelPhone) === 'Digicel');
check('Natcom auto-detects for known Natcom block', detectHaitiCarrierFromPhone(natcomPhone) === 'Natcom');

{
  const binding = carrierConfirmationBinding(digicelPhone, 'Digicel');
  check(
    'Digicel automatic detection and confirmation enables Kontinye',
    canContinue({ phone: digicelPhone, selectedCarrier: 'Digicel', confirmation: binding })
  );
  check(
    'Digicel without confirmation keeps Kontinye disabled',
    !canContinue({ phone: digicelPhone, selectedCarrier: 'Digicel', confirmation: null })
  );
}

{
  const binding = carrierConfirmationBinding(natcomPhone, 'Natcom');
  check(
    'Natcom automatic detection and confirmation enables Kontinye',
    canContinue({ phone: natcomPhone, selectedCarrier: 'Natcom', confirmation: binding })
  );
}

{
  // Manual unknown/override path: select Natcom then confirm
  const phone = '50900000001';
  const binding = carrierConfirmationBinding(phone, 'Natcom');
  check(
    'unknown carrier manual selection and confirmation enables Kontinye',
    detectHaitiCarrierFromPhone(phone) === null &&
      canContinue({ phone, selectedCarrier: 'Natcom', confirmation: binding })
  );
}

{
  const phone = natcomPhone;
  const mismatched = carrierConfirmationBinding(phone, 'Digicel');
  check(
    'carrier mismatch without confirmation blocks Kontinye',
    hasUnresolvedCarrierMismatch({
      phone,
      selectedCarrier: 'Digicel',
      confirmation: null,
    }) && !canContinue({ phone, selectedCarrier: 'Digicel', confirmation: null })
  );
  check(
    'carrier mismatch confirmation enables Kontinye',
    !hasUnresolvedCarrierMismatch({
      phone,
      selectedCarrier: 'Digicel',
      confirmation: mismatched,
    }) && canContinue({ phone, selectedCarrier: 'Digicel', confirmation: mismatched })
  );
}

{
  const first = carrierConfirmationBinding(digicelPhone, 'Digicel');
  const afterNumberChange = isCarrierSelectionConfirmed({
    phone: natcomPhone,
    selectedCarrier: 'Digicel',
    confirmation: first,
  });
  check('recipient number changes invalidate confirmation', afterNumberChange === false);
}

check(
  'checkout shows an explicit PrimaryButton confirmation action',
  topup.includes('carrierConfirmAction') &&
    topup.includes('PrimaryButton') &&
    topup.includes('confirmSelectedCarrier') &&
    topup.includes('setSendCarrierConfirmation')
);

check(
  'detected carrier is shown prominently before confirmation',
  topup.includes('carrierDetectedCard') &&
    topup.includes('carrierDetectedValue') &&
    topup.includes('copy.carrierSuggested')
);

check(
  'Kontinye stays gated on sendCarrierConfirmed',
  topup.includes('!sendCarrierConfirmed') &&
    topup.includes('disabled={!senderPhoneValid || !sendPhoneValid || !confirmedSendCarrier || !sendCarrierConfirmed || unresolvedSendCarrierMismatch}')
);

check(
  'confirmation resets when recipient number or carrier changes',
  topup.includes('setSendCarrierConfirmation(null)') &&
    topup.includes('onChangeText={(value) => {\n                          setSendPhoneNumber(withHaitiPrefix(value));') &&
    topup.includes('changeSendCarrier') &&
    /setSendCarrierConfirmation\(null\)/.test(topup.slice(topup.indexOf('const changeSendCarrier')))
);

check(
  'backend mismatch safeguards remain on pay path',
  topup.includes('hasUnresolvedCarrierMismatch') &&
    topup.includes('isCarrierSelectionConfirmed') &&
    topup.includes('carrierConfirmed')
);

if (failed > 0) {
  console.error(`${failed} carrier confirm UX checks failed`);
  process.exit(1);
}

console.log('carrier confirm UX checks passed');
