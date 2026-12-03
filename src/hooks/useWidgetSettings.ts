import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import { widgetApi, widgetFromSettings, widgetToDraft } from '../api/widget';
import type { VersionedWidget, WidgetDraft } from '../api/widget';
import { cabinetError, operationKey } from '../api/cabinet';
import { useRetry } from '../api/retry';
import { isDemoAuth, useSession } from '../auth/AuthProvider';
import { defaultWidget } from '../data';
import { useStore } from '../store';
import type { WidgetConfig } from '../types';

type Attempt = {
  key: string;
  operation: 'save' | 'reset';
  etag: string;
  draft?: WidgetDraft;
  view: WidgetConfig;
};
export function useWidgetSettings(id: string) {
  const { db, update, toast } = useStore();
  const { user } = useSession();
  const remote = !isDemoAuth;
  const [pending, setPending] = useRetry<Attempt>(
    `faq-widget-mutation:${user?.accountId}:${user?.id}:${id}`,
  );
  const [config, setConfig] = useState<WidgetConfig>(() =>
    remote
      ? (pending?.view ?? { ...defaultWidget })
      : (db.widgets[id] ?? {
          ...defaultWidget,
          name: `Консультант ${db.projects.find((p) => p.id === id)?.name || ''}`,
        }),
  );
  const [settings, setSettings] = useState<VersionedWidget>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(remote ? 'loading' : 'ready');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!remote) return;
    const controller = new AbortController();
    setStatus('loading');
    setError('');
    widgetApi
      .get(id, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setSettings(value);
        setConfig(pending?.view ?? widgetFromSettings(value));
        setStatus('ready');
      })
      .catch((failure) => {
        if (!controller.signal.aborted) {
          setError(cabinetError(failure));
          setStatus('error');
        }
      });
    return () => controller.abort();
  }, [id, remote, attempt]);
  const run = async (operation: 'save' | 'reset') => {
    if (busyRef.current || conflict) return;
    if (!remote) {
      const next = operation === 'reset' ? { ...defaultWidget } : { ...config, published: true };
      if (
        update((d) => {
          d.widgets[id] = next;
          if (operation === 'save') {
            const project = d.projects.find((p) => p.id === id);
            if (project) {
              project.active = true;
              project.progress = 100;
            }
          }
        })
      ) {
        setConfig(next);
        toast(operation === 'reset' ? 'Настройки сброшены' : 'Настройки сохранены');
      }
      return;
    }
    let action: Attempt;
    try {
      if (!settings) return;
      action = pending ?? {
        key: operationKey(),
        operation,
        etag: settings.etag,
        view: config,
        ...(operation === 'save' ? { draft: widgetToDraft(config) } : {}),
      };
    } catch (failure) {
      setError(cabinetError(failure));
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    setPending(action);
    try {
      const result = await widgetApi.mutate(
        id,
        action.operation,
        action.etag,
        action.key,
        action.draft,
      );
      if (!mounted.current) return;
      setSettings(result);
      setConfig(widgetFromSettings(result));
      setPending(undefined, action.key);
      toast(action.operation === 'reset' ? 'Настройки сброшены' : 'Настройки сохранены');
    } catch (failure) {
      if (!mounted.current) return;
      if (failure instanceof ApiError && failure.status === 412) {
        setConflict(true);
        setPending(undefined, action.key);
        setError(
          'Настройки изменены в другом окне. Ваши правки остались в форме. Загрузите актуальные настройки, чтобы продолжить.',
        );
      } else {
        if (failure instanceof ApiError && [400, 401, 403, 404, 409].includes(failure.status))
          setPending(undefined, action.key);
        setError(cabinetError(failure));
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return {
    remote,
    config,
    setConfig,
    status,
    error,
    conflict,
    busy,
    pending,
    run,
    reload: () => {
      if (!busyRef.current) {
        setConflict(false);
        setAttempt((n) => n + 1);
      }
    },
  };
}
