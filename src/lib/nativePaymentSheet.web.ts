import type { NativePaymentSheetClient } from '@/lib/topupPaymentSession';

export function useNativePaymentSheet(): NativePaymentSheetClient {
  return {
    initPaymentSheet: async () => ({ code: 'Failed', message: 'PaymentSheet is not available in the browser.' }),
    presentPaymentSheet: async () => ({ code: 'Failed', message: 'PaymentSheet is not available in the browser.' }),
  };
}
