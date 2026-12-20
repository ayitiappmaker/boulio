const EXPO_PUBLIC_ENV_NAMES = [
  'EXPO_PUBLIC_SUPABASE_URL',
  'EXPO_PUBLIC_SUPABASE_ANON_KEY',
  'EXPO_PUBLIC_POSTHOG_KEY',
  'EXPO_PUBLIC_POSTHOG_HOST',
  'EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY',
  'EXPO_PUBLIC_COMMUNITY_BETA_ENABLED',
] as const;

export type ExpoPublicEnvName = (typeof EXPO_PUBLIC_ENV_NAMES)[number];

const EXPO_PUBLIC_ENV_ALLOWLIST: ReadonlySet<string> = new Set(EXPO_PUBLIC_ENV_NAMES);

function isExpoPublicEnvName(name: string): name is ExpoPublicEnvName {
  return EXPO_PUBLIC_ENV_ALLOWLIST.has(name);
}

function readInlinedExpoPublicEnv(name: ExpoPublicEnvName): string {
  switch (name) {
    case 'EXPO_PUBLIC_SUPABASE_URL':
      return process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() ?? '';
    case 'EXPO_PUBLIC_SUPABASE_ANON_KEY':
      return process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? '';
    case 'EXPO_PUBLIC_POSTHOG_KEY':
      return process.env.EXPO_PUBLIC_POSTHOG_KEY?.trim() ?? '';
    case 'EXPO_PUBLIC_POSTHOG_HOST':
      return process.env.EXPO_PUBLIC_POSTHOG_HOST?.trim() ?? '';
    case 'EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY':
      return process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() ?? '';
    case 'EXPO_PUBLIC_COMMUNITY_BETA_ENABLED':
      return process.env.EXPO_PUBLIC_COMMUNITY_BETA_ENABLED?.trim() ?? '';
    default:
      return '';
  }
}

// Development rewrites the static reads above to Expo's virtual env module.
// That module never sees the extensionless `.env` file, and an empty value in
// `.env.local` replaces the Node environment. Production inlines the static
// reads, so this falls back only when that value is empty.
export function readExpoPublicEnv(name: ExpoPublicEnvName): string {
  if (!isExpoPublicEnvName(name)) {
    return '';
  }

  const inlined = readInlinedExpoPublicEnv(name);
  if (inlined) {
    return inlined;
  }

  const fallback = process.env[name];
  return typeof fallback === 'string' ? fallback.trim() : '';
}
