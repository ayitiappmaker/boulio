import { useStripe } from '@stripe/stripe-react-native';
import * as Linking from 'expo-linking';

import { Colors } from '@/constants/theme';
import type { NativePaymentSheetClient } from '@/lib/topupPaymentSession';

const paymentSheetAppearance = {
  colors: {
    primary: Colors.light.primary,
    background: Colors.light.background,
    componentBackground: Colors.light.surface,
    componentBorder: Colors.light.border,
    componentDivider: Colors.light.border,
    primaryText: Colors.light.text,
    secondaryText: Colors.light.muted,
    componentText: Colors.light.text,
    placeholderText: Colors.light.muted,
    icon: Colors.light.primary,
  },
};

export function useNativePaymentSheet(): NativePaymentSheetClient {
  const { initPaymentSheet, presentPaymentSheet } = useStripe();

  return {
    initPaymentSheet: async (clientSecret: string) => {
      const { error } = await initPaymentSheet({
        merchantDisplayName: 'Boulio',
        paymentIntentClientSecret: clientSecret,
        returnURL: Linking.createURL('stripe-redirect'),
        allowsDelayedPaymentMethods: false,
        paymentMethodOrder: ['card'],
        style: 'alwaysLight',
        appearance: paymentSheetAppearance,
      });
      return error ? { code: error.code, message: error.message } : null;
    },
    presentPaymentSheet: async () => {
      const { error } = await presentPaymentSheet();
      return error ? { code: error.code, message: error.message } : null;
    },
  };
}
