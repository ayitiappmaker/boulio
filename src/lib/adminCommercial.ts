import { getCurrentSession } from '@/lib/auth';
import { readExpoPublicEnv } from '@/lib/expoPublicEnv';

const baseUrl = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_URL').replace(/\/$/, '');
const anonKey = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_ANON_KEY');

export async function readAdminCommercial(action: string, options: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const session = await getCurrentSession();
  if (!session?.access_token || !baseUrl || !anonKey) throw new Error('Admin access unavailable');
  const response = await fetch(`${baseUrl}/functions/v1/admin-fulfillment-action`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...options }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) throw new Error(payload?.code ?? 'Commercial operations unavailable');
  return payload;
}
