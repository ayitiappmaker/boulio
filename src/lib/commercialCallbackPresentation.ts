import { useSyncExternalStore } from 'react';

let commercialCallback = false;

const listeners = new Set<() => void>();

export function setCommercialCallbackPresentation(
  value: boolean
) {
  if (commercialCallback === value) return;

  commercialCallback = value;

  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return commercialCallback;
}

export function useCommercialCallbackPresentation() {
  return useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => false
  );
}
