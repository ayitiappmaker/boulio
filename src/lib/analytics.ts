import { PostHog } from 'posthog-react-native';

import { customerIdentity, type CustomerKind } from '@/lib/customerAnalytics';
import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
import { createActivityTracker, createIdentityEventTracker } from '@/lib/betaAnalyticsPolicy';
import AsyncStorage from '@react-native-async-storage/async-storage';

export { customerIdentity, customerKindFromSession, payingRelationship, type CustomerKind, type PayingRelationship } from '@/lib/customerAnalytics';

type Carrier = 'digicel' | 'natcom';
type Flow = 'phone_credit' | 'data_bundle' | 'request_data';

type AnalyticsEvents = {
  app_launched: { first_install_launch: boolean };
  app_foregrounded: undefined;
  account_registered: undefined;
  account_verified: undefined;
  application_error: { category: 'render' };
  home_phone_credit_clicked: undefined;
  home_data_bundle_clicked: undefined;
  home_request_data_clicked: undefined;
  recipient_phone_valid: { flow: Flow; carrier: Carrier };
  topup_product_selected: {
    flow: Exclude<Flow, 'request_data'>;
    carrier: Carrier;
    product_type: 'airtime' | 'data';
    product_id: string;
    price_usd: number;
  };
  request_product_selected: { carrier: Carrier; product_id: string; price_usd: number };
  checkout_started: {
    target_type: 'topup_order' | 'data_request';
    carrier: Carrier;
    price_usd: number;
    customer_kind?: 'guest' | 'registered';
  };
  request_created: { carrier: Carrier; price_usd: number };
  request_shared: { method: 'whatsapp' | 'native_share' | 'copy_link' };
  receipt_shared: { method: 'whatsapp' | 'native_share' | 'copy_text' };
  request_payment_viewed: { carrier: Carrier; price_usd: number };
  request_payment_started: { carrier: Carrier; price_usd: number };
  payment_sheet_result: {
    phase: 'canceled' | 'unsuccessful' | 'processing' | 'confirmed' | 'unavailable' | 'web_unavailable';
    price_usd: number;
    customer_kind?: 'guest' | 'registered';
    paying_relationship?: 'first' | 'returning';
  };
};

const activity = createActivityTracker();
const firstLaunchKey = 'boulio:analytics:first-launch-recorded';
const registered = createIdentityEventTracker();
const verified = createIdentityEventTracker();

export async function trackAppLaunch() {
  if (!posthogKey || !posthogHost) return;
  if (!activity.launch()) return;
  let firstInstallLaunch = false;
  try {
    firstInstallLaunch = (await AsyncStorage.getItem(firstLaunchKey)) !== '1';
    if (firstInstallLaunch) await AsyncStorage.setItem(firstLaunchKey, '1');
  } catch {
    // Local persistence errors must not interrupt launch.
  }
  trackAnalyticsEvent('app_launched', { first_install_launch: firstInstallLaunch });
}

export function trackAppStateChange(state: string, now = Date.now()) {
  if (activity.change(state, now)) trackAnalyticsEvent('app_foregrounded');
}

export function trackAccountRegistered(userId: string) {
  if (registered(userId)) {
    identifyCustomer({ userId, customerKind: 'registered' });
    trackAnalyticsEvent('account_registered');
  }
}

export function trackAccountVerified(userId: string) {
  if (verified(userId)) {
    identifyCustomer({ userId, customerKind: 'registered' });
    trackAnalyticsEvent('account_verified');
  }
}

export function reportApplicationError(category: 'render') {
  trackAnalyticsEvent('application_error', { category });
}

const posthogKey = readExpoPublicEnv('EXPO_PUBLIC_POSTHOG_KEY');
const posthogHost = readExpoPublicEnv('EXPO_PUBLIC_POSTHOG_HOST');

export const analyticsClient = new PostHog(posthogKey || 'posthog_not_configured', {
  host: posthogHost || 'https://us.i.posthog.com',
  disabled: !posthogKey || !posthogHost,
  persistence: 'memory',
  captureAppLifecycleEvents: false,
  enableSessionReplay: false,
});

export function identifyCustomer(input: { userId: string; customerKind: CustomerKind }) {
  const identity = customerIdentity(input);
  try {
    analyticsClient.identify(identity.distinctId, identity.properties);
  } catch {
    // Analytics must never interrupt the product flow.
  }
}

export function trackAnalyticsEvent<EventName extends keyof AnalyticsEvents>(
  event: EventName,
  ...args: AnalyticsEvents[EventName] extends undefined ? [] : [properties: AnalyticsEvents[EventName]]
) {
  try {
    analyticsClient.capture(event, args[0]);
  } catch {
    // Analytics must never interrupt the product flow.
  }
}

export function analyticsCarrier(carrier: 'Digicel' | 'Natcom'): Carrier {
  return carrier.toLowerCase() as Carrier;
}
