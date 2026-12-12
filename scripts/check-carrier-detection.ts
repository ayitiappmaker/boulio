import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HAITI_CARRIER_ALLOCATION_SOURCE,
  carrierConfirmationBinding,
  detectHaitiCarrierFromPhone,
  hasUnresolvedCarrierMismatch,
  isCarrierSelectionConfirmed,
} from '../src/lib/carrierDetection.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;

function check(name: string, passed: boolean) {
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
  if (!passed) {
    failed += 1;
  }
}

check(
  'allocation sources are documented',
  HAITI_CARRIER_ALLOCATION_SOURCE.includes('ITU OB 1118') &&
    HAITI_CARRIER_ALLOCATION_SOURCE.includes('ITU OB 983') &&
    HAITI_CARRIER_ALLOCATION_SOURCE.includes('libphonenumber')
);

check('4932 suggests Digicel', detectHaitiCarrierFromPhone('50949321234') === 'Digicel');
check('4900 suggests Digicel', detectHaitiCarrierFromPhone('49001234') === 'Digicel');
check('4949 suggests Digicel', detectHaitiCarrierFromPhone('+509 4949 1234') === 'Digicel');
check('44 suggests Digicel', detectHaitiCarrierFromPhone('50944123456') === 'Digicel');
check('46 suggests Digicel', detectHaitiCarrierFromPhone('46123456') === 'Digicel');
check('37 suggests Digicel', detectHaitiCarrierFromPhone('50937123456') === 'Digicel');
check('390 suggests Digicel', detectHaitiCarrierFromPhone('39001234') === 'Digicel');
check('399 suggests Digicel', detectHaitiCarrierFromPhone('39991234') === 'Digicel');

check('40 suggests Natcom', detectHaitiCarrierFromPhone('50940123456') === 'Natcom');
check('32 suggests Natcom', detectHaitiCarrierFromPhone('32123456') === 'Natcom');
check('33 suggests Natcom', detectHaitiCarrierFromPhone('50933123456') === 'Natcom');
check('35 suggests Natcom', detectHaitiCarrierFromPhone('35123456') === 'Natcom');

check('48 remains unknown', detectHaitiCarrierFromPhone('48123456') === null);
check('495 remains unknown', detectHaitiCarrierFromPhone('49501234') === null);
check('395 remains unknown', detectHaitiCarrierFromPhone('39501234') === null);
check('invalid length stays unknown', detectHaitiCarrierFromPhone('1234567') === null);

const digicelPhone = '50949321234';
const suggested = detectHaitiCarrierFromPhone(digicelPhone);
const unconfirmed = {
  phone: digicelPhone,
  selectedCarrier: suggested,
  confirmation: null,
};
check('suggestion alone is not a confirmed selection', suggested === 'Digicel' && !isCarrierSelectionConfirmed(unconfirmed));

const confirmed = {
  phone: digicelPhone,
  selectedCarrier: 'Digicel' as const,
  confirmation: carrierConfirmationBinding(digicelPhone, 'Digicel'),
};
check('explicit confirmation is required before continuing', isCarrierSelectionConfirmed(confirmed) === true);

const corrected = {
  phone: digicelPhone,
  selectedCarrier: 'Natcom' as const,
  confirmation: carrierConfirmationBinding(digicelPhone, 'Natcom'),
};
check('manual correction to Natcom can be confirmed', isCarrierSelectionConfirmed(corrected) === true);
check(
  'a Digicel suggestion with unconfirmed Natcom selection is an unresolved mismatch',
  hasUnresolvedCarrierMismatch({ phone: digicelPhone, selectedCarrier: 'Natcom', confirmation: null })
);
check(
  'a Digicel suggestion with confirmed Natcom selection is resolved',
  !hasUnresolvedCarrierMismatch(corrected)
);

const afterPhoneChange = {
  phone: '50940123456',
  selectedCarrier: 'Digicel' as const,
  confirmation: carrierConfirmationBinding(digicelPhone, 'Digicel'),
};
check('confirmation for a previous recipient does not carry over', !isCarrierSelectionConfirmed(afterPhoneChange));

const afterCarrierChange = {
  phone: digicelPhone,
  selectedCarrier: 'Natcom' as const,
  confirmation: carrierConfirmationBinding(digicelPhone, 'Digicel'),
};
check('confirmation resets when the selected carrier changes', !isCarrierSelectionConfirmed(afterCarrierChange));

const topup = readFileSync(join(root, 'src/app/topup.tsx'), 'utf8');
const migration = readFileSync(
  join(root, 'supabase/migrations/20261212_000021_boulio_haiti_carrier_allocations.sql'),
  'utf8'
);
const detection = readFileSync(join(root, 'src/lib/carrierDetection.ts'), 'utf8');

check('checkout requires confirmed carrier before product selection', topup.includes('!sendCarrierConfirmed'));
check('checkout shows suggested carrier copy', topup.includes('carrierSuggested') && !topup.includes('copy.carrierDetected'));
check('confirmation button is available for matching suggestions', topup.includes('confirmedSendCarrier && !sendCarrierConfirmed'));
check('backend allocation migration updates haiti_carrier_from_phone', migration.includes("when left(value, 3) in ('490', '491', '492', '493', '494') then 'Digicel'"));
check('backend keeps 48 and unlisted 49x unknown', migration.includes('else null') && !migration.includes("when '48' then") && !migration.includes("'495'"));
check('frontend documents ITU and libphonenumber sources', detection.includes('ITU Operational Bulletin No. 1118'));

if (failed > 0) {
  console.error(`${failed} carrier detection checks failed`);
  process.exit(1);
}

console.log('carrier detection checks passed');
