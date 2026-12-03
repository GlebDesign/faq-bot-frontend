import { ApiError, httpRequest } from '../api';
import { cabinetMutation, listPages } from './cabinet';

// REST draft.4, backend dev c4d5bb805500d5816d97a3ffab156533d45fa638.
export const supportCategories = {
  technical: 'Техническая проблема',
  integration: 'Вопрос по интеграции',
  partner: 'Партнёрское подключение',
  client_hosted: 'Размещение на серверах клиента',
  other: 'Другой вопрос',
} as const;
export const supportStatuses = {
  open: 'Новая',
  in_progress: 'В работе',
  resolved: 'Решена',
  closed: 'Закрыта',
} as const;
export type SupportInput = {
  category: keyof typeof supportCategories;
  agent_id: string | null;
  description: string;
};
export type SupportTicket = SupportInput & {
  id: string;
  status: keyof typeof supportStatuses;
  history: { status: keyof typeof supportStatuses; changed_at: string }[];
  attachment_ids: string[];
  created_at: string;
};
function validate(ticket: SupportTicket) {
  if (
    !ticket ||
    typeof ticket.id !== 'string' ||
    !ticket.id ||
    !Object.hasOwn(supportStatuses, ticket.status) ||
    !Object.hasOwn(supportCategories, ticket.category) ||
    typeof ticket.description !== 'string' ||
    (ticket.agent_id !== null && typeof ticket.agent_id !== 'string') ||
    !Number.isFinite(Date.parse(ticket.created_at)) ||
    !Array.isArray(ticket.attachment_ids) ||
    !Array.isArray(ticket.history) ||
    ticket.history.some(
      (entry) =>
        !entry ||
        !Object.hasOwn(supportStatuses, entry.status) ||
        !Number.isFinite(Date.parse(entry.changed_at)),
    )
  )
    throw new ApiError(502, 'Не удалось прочитать данные заявки. Повторите загрузку.');
  return ticket;
}
const collection = '/v1/support/tickets';
export const supportApi = {
  async changeStatus(id: string, status: 'in_progress' | 'resolved' | 'closed', key: string) {
    return validate(
      await cabinetMutation<SupportTicket>(
        `/v1/platform/support/tickets/${encodeURIComponent(id)}`,
        'PATCH',
        key,
        { status },
      ),
    );
  },
  async list(signal?: AbortSignal) {
    return (await listPages<SupportTicket>(collection, signal)).map(validate);
  },
  async get(id: string, signal?: AbortSignal) {
    return validate(
      await httpRequest<SupportTicket>(`${collection}/${encodeURIComponent(id)}`, { signal }),
    );
  },
  async create(input: SupportInput, key: string) {
    const result = validate(await cabinetMutation<SupportTicket>(collection, 'POST', key, input));
    return this.get(result.id);
  },
};
