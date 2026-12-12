import type { ReactElement } from 'react';
import { StripeProvider } from '@stripe/stripe-react-native';
import * as Linking from 'expo-linking';

import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
import { canUsePublishableKey } from '@/lib/topupPaymentSession';

export function AppStripeProvider({ children }: { children: ReactElement }) {
  const publishableKey = readExpoPublicEnv('EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY');
  if (!canUsePublishableKey(publishableKey)) {
    return children;
  }

  const urlScheme = new URL(Linking.createURL('stripe-redirect')).protocol.replace(':', '');
  return (
    <StripeProvider publishableKey={publishableKey} urlScheme={urlScheme}>
      {children}
    </StripeProvider>
  );
}
