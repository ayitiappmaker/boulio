import type { ReactElement } from 'react';
import { StripeProvider } from '@stripe/stripe-react-native';
import * as Linking from 'expo-linking';

import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
import { classifyPublishableKey, logPaymentDebug } from '@/lib/paymentDebug';
import { canUsePublishableKey } from '@/lib/topupPaymentSession';

let lastProviderLog = '';

export function AppStripeProvider({ children }: { children: ReactElement }) {
  const publishableKey = readExpoPublicEnv('EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY');
  const keyClass = classifyPublishableKey(publishableKey);
  const eligible = canUsePublishableKey(publishableKey);
  const providerLog = `${keyClass}:${eligible}`;
  if (providerLog !== lastProviderLog) {
    lastProviderLog = providerLog;
    logPaymentDebug('stripe_provider', { keyClass, eligible });
  }
  if (!eligible) {
    return children;
  }

  const urlScheme = new URL(Linking.createURL('stripe-redirect')).protocol.replace(':', '');
  return (
    <StripeProvider publishableKey={publishableKey} urlScheme={urlScheme}>
      {children}
    </StripeProvider>
  );
}
