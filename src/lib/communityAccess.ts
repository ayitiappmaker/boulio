import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { COMMUNITY_DEMO_ENABLED } from './communityDiscovery';
import { supabase } from './supabase';
import { acceptCommunityAvailability } from './communityBetaPolicy';

export async function checkCommunityAvailability(): Promise<boolean> {
  if (!supabase) return false;

  try {
    const { data, error } = await supabase.rpc('community_is_enabled');
    return acceptCommunityAvailability(data, error);
  } catch {
    return false;
  }
}

export type CommunityAccessStatus = 'checking' | 'allowed' | 'denied';

export function useCommunityAccess(): CommunityAccessStatus {
  const [status, setStatus] = useState<CommunityAccessStatus>(
    COMMUNITY_DEMO_ENABLED ? 'allowed' : 'checking',
  );

  useEffect(() => {
    if (COMMUNITY_DEMO_ENABLED) return;

    let mounted = true;
    let request = 0;

    const refresh = async () => {
      const current = ++request;

      if (mounted) setStatus('checking');

      const enabled = await checkCommunityAvailability();

      if (mounted && current === request) {
        setStatus(enabled ? 'allowed' : 'denied');
      }
    };

    void refresh();

    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });

    return () => {
      mounted = false;
      request += 1;
      listener.remove();
    };
  }, []);

  return status;
}
