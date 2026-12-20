import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import * as Updates from 'expo-updates';

import { getCurrentSession, subscribeToSessionChanges } from './auth';
import { canCheckCommunityBeta, acceptCommunityEligibility } from './communityBetaPolicy';
import { COMMUNITY_DEMO_ENABLED } from './communityDiscovery';
import { readExpoPublicEnv } from './expoPublicEnv';
import { supabase } from './supabase';

const betaConfigured = canCheckCommunityBeta(
  COMMUNITY_DEMO_ENABLED, Updates.channel, readExpoPublicEnv('EXPO_PUBLIC_COMMUNITY_BETA_ENABLED'),
);

export async function checkCommunityBetaEligibility(): Promise<boolean> {
  if (!betaConfigured || !supabase) return false;
  try {
    if (!await getCurrentSession()) return false;
    const { data, error } = await supabase.rpc('community_beta_eligible');
    return acceptCommunityEligibility(data, error);
  } catch {
    return false;
  }
}

export type CommunityAccessStatus = 'checking' | 'allowed' | 'denied';

export function useCommunityAccess(): CommunityAccessStatus {
  const [status, setStatus] = useState<CommunityAccessStatus>(
    COMMUNITY_DEMO_ENABLED ? 'allowed' : betaConfigured ? 'checking' : 'denied',
  );

  useEffect(() => {
    if (!betaConfigured) return;
    let mounted = true;
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      if (mounted) setStatus('checking');
      const eligible = await checkCommunityBetaEligibility();
      if (mounted && current === request) setStatus(eligible ? 'allowed' : 'denied');
    };
    void refresh();
    const unsubscribe = subscribeToSessionChanges((session) => {
      if (!session) { request += 1; setStatus('denied'); }
      else void refresh();
    });
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => { mounted = false; request += 1; unsubscribe(); listener.remove(); };
  }, []);

  return status;
}
