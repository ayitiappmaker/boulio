export function maskPhoneNumber(phoneNumber: string) {
  const digits = phoneNumber.replace(/\D/g, '');
  if (digits.length < 4) {
    return '••••';
  }

  return `•••• ${digits.slice(-4)}`;
}
