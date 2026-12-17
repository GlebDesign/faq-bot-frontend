import { useEffect, useRef } from 'react';

/** Read pending results with a bounded backoff. Never repeat a mutation automatically. */
export function usePendingRefresh(
  waiting: boolean,
  paused: boolean,
  refresh: () => void,
  scope: string,
) {
  const callback = useRef(refresh);
  callback.current = refresh;
  const budget = useRef({ scope, started: 0, attempt: 0 });
  useEffect(() => {
    if (budget.current.scope !== scope || !waiting)
      budget.current = { scope, started: 0, attempt: 0 };
    if (!waiting || paused) return;
    const state = budget.current;
    state.started ||= Date.now();
    if (Date.now() - state.started >= 60000) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      if (document.hidden || !navigator.onLine || Date.now() - state.started >= 60000) return;
      timer = setTimeout(
        () => {
          state.attempt++;
          callback.current();
        },
        Math.min(8000, 2000 * 2 ** Math.min(state.attempt, 2)),
      );
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('online', schedule);
    window.addEventListener('offline', schedule);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('online', schedule);
      window.removeEventListener('offline', schedule);
    };
  }, [scope, waiting, paused]);
}
