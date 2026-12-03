import { useCallback, useEffect, useState } from 'react';
import { supportApi, supportCategories, supportStatuses } from '../api/support';
import type { SupportTicket } from '../api/support';
import { cabinetError } from '../api/cabinet';
import { isDemoAuth } from '../auth/AuthProvider';
import { useStore } from '../store';
import type { Ticket } from '../types';

export function ticketView(item: SupportTicket): Ticket {
  const [first, ...rest] = item.description.split('\n\n');
  const hasTitle = rest.length > 0 && [...first].length <= 120;
  const date = (value: string) => new Date(value).toLocaleString('ru-RU');
  return {
    id: item.id,
    title: hasTitle ? first : [...item.description].slice(0, 80).join(''),
    description: hasTitle ? rest.join('\n\n') : item.description,
    category: supportCategories[item.category],
    projectId: item.agent_id ?? '',
    status: supportStatuses[item.status],
    created: date(item.created_at),
    updated: date(item.history.at(-1)?.changed_at ?? item.created_at),
    history: item.history.map((entry) => ({
      date: date(entry.changed_at),
      title: {
        open: 'Заявка создана',
        in_progress: 'Взята в работу',
        resolved: 'Заявка решена',
        closed: 'Заявка закрыта',
      }[entry.status],
      body: `Статус: ${supportStatuses[entry.status]}`,
    })),
  };
}
export function useSupportTickets() {
  const { db } = useStore();
  const remote = !isDemoAuth;
  const [items, setItems] = useState<Ticket[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(remote ? 'loading' : 'ready');
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!remote) return;
    const controller = new AbortController();
    setStatus('loading');
    setItems([]);
    setError('');
    supportApi
      .list(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setItems(result.map(ticketView));
        setStatus('ready');
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        setError(cabinetError(failure));
        setStatus('error');
      });
    return () => controller.abort();
  }, [remote, version]);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  const upsert = useCallback(
    (item: SupportTicket) =>
      setItems((items) =>
        items.some((entry) => entry.id === item.id)
          ? items.map((entry) => (entry.id === item.id ? ticketView(item) : entry))
          : [ticketView(item), ...items],
      ),
    [],
  );
  return { remote, items: remote ? items : db.tickets, status, error, refresh, upsert };
}
