export const MINIMUM_PASSWORD_LENGTH = 12;

export function isPasswordLongEnough(password: string): boolean {
  return password.length >= MINIMUM_PASSWORD_LENGTH;
}

export function isPasswordTooShortMessage(message: string): boolean {
  return /at least \d+ characters/i.test(message);
}
