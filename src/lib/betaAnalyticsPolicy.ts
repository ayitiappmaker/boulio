const FOREGROUND_MIN_INTERVAL_MS = 30_000;

export function createActivityTracker() {
  let launched = false;
  let backgrounded = false;
  let lastForeground = 0;
  return {
    launch() {
      if (launched) return false;
      launched = true;
      return true;
    },
    change(state: string, now: number) {
      if (state === 'background') {
        backgrounded = true;
        return false;
      }
      if (state !== 'active' || !backgrounded) return false;
      backgrounded = false;
      if (now - lastForeground < FOREGROUND_MIN_INTERVAL_MS) return false;
      lastForeground = now;
      return true;
    },
  };
}

export function createIdentityEventTracker() {
  const seen = new Set<string>();
  return (userId: string) => {
    if (!userId || seen.has(userId)) return false;
    seen.add(userId);
    return true;
  };
}

export function shouldResetIdentity(previousUser: string | null, nextUser: string | null) {
  return Boolean(previousUser && previousUser !== nextUser);
}
