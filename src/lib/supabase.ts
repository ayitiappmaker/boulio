import { createClient } from '@supabase/supabase-js';

import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
import { platformStorage } from '@/lib/storage';

export const supabaseUrl = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_URL');
const supabaseAnonKey = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_ANON_KEY');

const isConfigured = Boolean(supabaseUrl && supabaseAnonKey);
export const supabase = isConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: false,
        persistSession: true,
        storage: platformStorage,
      },
    })
  : null;

export const isSupabaseConfigured = isConfigured;
