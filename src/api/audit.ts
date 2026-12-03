import { ApiError, httpRequest } from '../api';

// REST draft.4, backend dev c4d5bb805500d5816d97a3ffab156533d45fa638.
export type AuditEvent = {
  id: string;
  account_id: string;
  actor_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  request_id: string | null;
  created_at: string;
};
export type AuditFilters = Partial<
  Record<'from' | 'to' | 'actor' | 'action' | 'outcome' | 'entity', string>
>;
export type AuditPage = { items: AuditEvent[]; next_cursor: string | null };
export const auditActions: Record<string, string> = {
  'widget.settings_updated': 'Настройки виджета изменены',
  'agent.created': 'Проект создан',
  'agent.updated': 'Проект изменён',
  'agent.deleted': 'Проект удалён',
  'support.ticket_created': 'Заявка в поддержку создана',
  'support.ticket_status_changed': 'Статус заявки изменён',
  'package.requested': 'Пакет запрошен',
  'package.request_cancelled': 'Заявка на пакет отменена',
  'package.request_approved': 'Заявка на пакет одобрена',
  'package.request_rejected': 'Заявка на пакет отклонена',
};
function validate(event: AuditEvent) {
  if (
    !event ||
    !['id', 'account_id', 'action', 'resource_type', 'created_at'].every(
      (key) => typeof event[key as keyof AuditEvent] === 'string' && event[key as keyof AuditEvent],
    ) ||
    !['actor_id', 'resource_id', 'request_id'].every(
      (key) =>
        event[key as keyof AuditEvent] === null ||
        typeof event[key as keyof AuditEvent] === 'string',
    ) ||
    !Number.isFinite(Date.parse(event.created_at))
  )
    throw new ApiError(502, 'Не удалось прочитать событие журнала. Повторите загрузку.');
  return event;
}
export const auditApi = {
  async list(filters: AuditFilters, cursor?: string, signal?: AbortSignal): Promise<AuditPage> {
    const query = new URLSearchParams({ limit: '20' });
    for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
    if (cursor) query.set('cursor', cursor);
    const page = await httpRequest<AuditPage>(`/v1/audit-events?${query}`, { signal });
    if (
      !page ||
      !Array.isArray(page.items) ||
      (cursor !== undefined && page.next_cursor === cursor) ||
      (page.next_cursor !== null && (typeof page.next_cursor !== 'string' || !page.next_cursor))
    )
      throw new ApiError(502, 'Не удалось прочитать журнал. Повторите загрузку.');
    return { items: page.items.map(validate), next_cursor: page.next_cursor };
  },
  async get(id: string, signal?: AbortSignal) {
    return validate(
      await httpRequest<AuditEvent>(`/v1/audit-events/${encodeURIComponent(id)}`, { signal }),
    );
  },
};
