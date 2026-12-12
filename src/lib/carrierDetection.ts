type HaitiCarrier = 'Digicel' | 'Natcom';

/**
 * Haiti mobile carrier allocations used for checkout suggestions.
 *
 * Sources:
 * - ITU Operational Bulletin No. 1118 (1.II.2017), CONATEL communication of 20.I.2017:
 *   Digicel mobile blocks 30, 31, 34, 36-38, 390-394, 399, 44, 46, 47, 490-494;
 *   Natcom mobile blocks 40-43.
 * - ITU Operational Bulletin No. 983 (1.VI.2011), CONATEL communication of 18.V.2011:
 *   Natcom series +509 32XX XXXX and +509 33XX XXXX.
 * - Google libphonenumber carrier metadata for +509 (cross-check): Natcom 32, 33, 35, 40-43;
 *   Digicel broader 3x with those Natcom overrides, plus 44 and 46-49.
 *
 * Matching uses the longest listed block. Unlisted blocks stay unknown so the
 * customer must choose Digicel or Natcom explicitly.
 */
const CARRIER_BLOCKS: ReadonlyArray<{ prefix: string; carrier: HaitiCarrier }> = [
  { prefix: '490', carrier: 'Digicel' },
  { prefix: '491', carrier: 'Digicel' },
  { prefix: '492', carrier: 'Digicel' },
  { prefix: '493', carrier: 'Digicel' },
  { prefix: '494', carrier: 'Digicel' },
  { prefix: '390', carrier: 'Digicel' },
  { prefix: '391', carrier: 'Digicel' },
  { prefix: '392', carrier: 'Digicel' },
  { prefix: '393', carrier: 'Digicel' },
  { prefix: '394', carrier: 'Digicel' },
  { prefix: '399', carrier: 'Digicel' },
  { prefix: '30', carrier: 'Digicel' },
  { prefix: '31', carrier: 'Digicel' },
  { prefix: '34', carrier: 'Digicel' },
  { prefix: '36', carrier: 'Digicel' },
  { prefix: '37', carrier: 'Digicel' },
  { prefix: '38', carrier: 'Digicel' },
  { prefix: '44', carrier: 'Digicel' },
  { prefix: '46', carrier: 'Digicel' },
  { prefix: '47', carrier: 'Digicel' },
  { prefix: '32', carrier: 'Natcom' },
  { prefix: '33', carrier: 'Natcom' },
  { prefix: '35', carrier: 'Natcom' },
  { prefix: '40', carrier: 'Natcom' },
  { prefix: '41', carrier: 'Natcom' },
  { prefix: '42', carrier: 'Natcom' },
  { prefix: '43', carrier: 'Natcom' },
];

const SORTED_CARRIER_BLOCKS = [...CARRIER_BLOCKS].sort((left, right) => right.prefix.length - left.prefix.length);

export const HAITI_CARRIER_ALLOCATION_SOURCE =
  'ITU OB 1118 (2017-02-01) CONATEL 2017-01-20; ITU OB 983 (2011-06-01) CONATEL 2011-05-18; libphonenumber +509 carrier metadata';

export function normalizeHaitiPhoneForDisplay(phone: string) {
  const localDigits = normalizeHaitiLocalDigits(phone);
  if (!localDigits) {
    return null;
  }

  return `+509${localDigits}`;
}

export function normalizeHaitiPhoneForFulfillment(phone: string) {
  const localDigits = normalizeHaitiLocalDigits(phone);
  if (!localDigits) {
    return null;
  }

  return `509${localDigits}`;
}

export function isValidHaitiMobilePhone(phone: string) {
  return normalizeHaitiLocalDigits(phone) !== null;
}

export function detectHaitiCarrierFromPhone(phone: string): HaitiCarrier | null {
  const localDigits = normalizeHaitiLocalDigits(phone);
  if (!localDigits) {
    return null;
  }

  for (const block of SORTED_CARRIER_BLOCKS) {
    if (localDigits.startsWith(block.prefix)) {
      return block.carrier;
    }
  }

  return null;
}

export type CarrierConfirmation = {
  phone: string;
  carrier: HaitiCarrier;
};

export function carrierConfirmationBinding(phone: string, carrier: HaitiCarrier): CarrierConfirmation | null {
  const normalized = normalizeHaitiPhoneForFulfillment(phone);
  if (!normalized) {
    return null;
  }

  return { phone: normalized, carrier };
}

export function isCarrierSelectionConfirmed(input: {
  phone: string;
  selectedCarrier: HaitiCarrier | null;
  confirmation: CarrierConfirmation | null;
}) {
  if (!input.selectedCarrier || !input.confirmation) {
    return false;
  }

  const binding = carrierConfirmationBinding(input.phone, input.selectedCarrier);
  if (!binding) {
    return false;
  }

  return input.confirmation.phone === binding.phone && input.confirmation.carrier === binding.carrier;
}

export function hasUnresolvedCarrierMismatch(input: {
  phone: string;
  selectedCarrier: HaitiCarrier | null;
  confirmation: CarrierConfirmation | null;
}) {
  const detected = detectHaitiCarrierFromPhone(input.phone);
  if (!detected || !input.selectedCarrier || detected === input.selectedCarrier) {
    return false;
  }

  return !isCarrierSelectionConfirmed(input);
}

function normalizeHaitiLocalDigits(phone: string) {
  const digits = phone.replace(/\D/g, '');

  if (digits.length === 8) {
    return digits;
  }

  if (digits.length === 11 && digits.startsWith('509')) {
    return digits.slice(3);
  }

  if (phone.trim().startsWith('+509')) {
    const plusPrefixedDigits = phone.replace(/[^\d]/g, '');
    if (plusPrefixedDigits.length === 11 && plusPrefixedDigits.startsWith('509')) {
      return plusPrefixedDigits.slice(3);
    }
  }

  return null;
}
