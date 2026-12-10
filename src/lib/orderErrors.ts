export function orderErrorCode(message: string) {
  if (message.includes('UNPAID_ORDER_LIMIT')) {
    return 'UNPAID_ORDER_LIMIT';
  }
  if (message.includes('SENDER_PHONE_INVALID')) {
    return 'SENDER_PHONE_INVALID';
  }
  if (message.includes('SENDER_EMAIL_INVALID')) {
    return 'SENDER_EMAIL_INVALID';
  }
  return message;
}
