function readInlinedExpoPublicEnv(name: string): string {
  switch (name) {
    case 'EXPO_PUBLIC_SUPABASE_URL':
      return process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() ?? '';
    case 'EXPO_PUBLIC_SUPABASE_ANON_KEY':
      return process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? '';
    case 'EXPO_PUBLIC_POSTHOG_KEY':
      return process.env.EXPO_PUBLIC_POSTHOG_KEY?.trim() ?? '';
    case 'EXPO_PUBLIC_POSTHOG_HOST':
      return process.env.EXPO_PUBLIC_POSTHOG_HOST?.trim() ?? '';
    default:
      return '';
  }
}

// Development rewrites the static reads above to Expo's virtual env module.
// That module never sees the extensionless `.env` file, and an empty value in
// `.env.local` replaces the Node environment. Production inlines the static
// reads, so this falls back only when that value is empty.
export function readExpoPublicEnv(name: string): string {
  const inlined = readInlinedExpoPublicEnv(name);
  if (inlined) {
    return inlined;
  }

  const fallback = process.env[name];
  return typeof fallback === 'string' ? fallback.trim() : '';
}
