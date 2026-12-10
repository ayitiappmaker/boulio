import type { NativePaymentSheetClient } from '@/lib/topupPaymentSession';

export function useNativePaymentSheet(): NativePaymentSheetClient {
  return {
    initPaymentSheet: async () => ({ code: 'Failed', message: 'PaymentSheet is not available on this platform.' }),
    presentPaymentSheet: async () => ({ code: 'Failed', message: 'PaymentSheet is not available on this platform.' }),
  };
}
