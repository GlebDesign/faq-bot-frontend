import { useCallback, useState } from 'react';

export function useRetry<T extends { key: string }>(storageKey: string) {
  const [attempt, setAttempt] = useState<T | undefined>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
      if (typeof saved?.key === 'string') return saved;
    } catch {
      return undefined;
    }
  });
  const save = useCallback(
    (value?: T, previousKey?: string) => {
      setAttempt(value);
      try {
        const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
        if (previousKey && saved?.key !== previousKey) return;
        if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
        else sessionStorage.removeItem(storageKey);
      } catch {
        // Retry remains available in memory when session storage is unavailable.
      }
    },
    [storageKey],
  );
  return [attempt, save] as const;
}
