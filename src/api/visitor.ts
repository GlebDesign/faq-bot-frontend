import { ApiError, httpRequest } from '../api';
import { validWidgetDraft } from './widget';
import type { WidgetDraft } from './widget';
import type { ChatMessage, ChatReply } from './chat';
import { validContactEmail } from './contacts';

// Planned REST draft.4, backend dev 195c70f11e8fae9ffb466509105e9a763b7c992f.
export type VisitorSession = {
  session_token: string;
  expires_at: string;
  conversation_id: string;
  config_revision: number;
  widget_config: WidgetDraft;
  consent_version: string;
  consent_text: string;
};
export type ContactInput = {
  message_id: string;
  contact: string;
  consent: true;
  consent_version: string;
};
export type ContactReceipt = { request_id: string; status: 'received' };
const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
export function validVisitorSession(value: VisitorSession): boolean {
  return (
    !!value &&
    typeof value.session_token === 'string' &&
    !!value.session_token &&
    value.session_token.length <= 4096 &&
    Number.isFinite(Date.parse(value.expires_at)) &&
    Date.parse(value.expires_at) > Date.now() &&
    id(value.conversation_id) &&
    Number.isSafeInteger(value.config_revision) &&
    value.config_revision > 0 &&
    validWidgetDraft(value.widget_config) &&
    typeof value.consent_version === 'string' &&
    !!value.consent_version &&
    value.consent_version.length <= 80 &&
    typeof value.consent_text === 'string' &&
    !!value.consent_text.trim() &&
    value.consent_text.length <= 1000
  );
}
const options = (session: VisitorSession, signal?: AbortSignal): RequestInit => ({
  credentials: 'omit',
  headers: { Authorization: `Bearer ${session.session_token}` },
  signal,
});
export const visitorApi = {
  async create(publicId: string) {
    const value = await httpRequest<VisitorSession>('/v1/widget/sessions', {
      method: 'POST',
      credentials: 'omit',
      body: JSON.stringify({ agent_public_id: publicId }),
    });
    if (!validVisitorSession(value))
      throw new ApiError(502, 'Не удалось открыть чат. Повторите попытку.');
    return value;
  },
  async history(session: VisitorSession, signal?: AbortSignal) {
    const result: ChatMessage[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: '100' });
      if (cursor) query.set('cursor', cursor);
      const page = await httpRequest<{ items: ChatMessage[]; next_cursor: string | null }>(
        `/v1/widget/messages?${query}`,
        options(session, signal),
      );
      if (
        !page ||
        !Array.isArray(page.items) ||
        (page.next_cursor !== null &&
          (typeof page.next_cursor !== 'string' ||
            !page.next_cursor ||
            seen.has(page.next_cursor))) ||
        page.items.some(
          (item) =>
            !item ||
            !id(item.id) ||
            item.conversation_id !== session.conversation_id ||
            !['accepted', 'generating', 'completed', 'no_answer', 'failed', 'cancelled'].includes(
              item.status,
            ) ||
            typeof item.question !== 'string' ||
            (item.answer !== null && typeof item.answer !== 'string') ||
            !Number.isFinite(Date.parse(item.created_at)),
        )
      )
        throw new ApiError(502, 'Не удалось прочитать сообщения. Повторите загрузку.');
      result.push(...page.items);
      cursor = page.next_cursor;
      if (cursor) seen.add(cursor);
    } while (cursor !== null);
    return [...new Map(result.map((item) => [item.id, item])).values()];
  },
  async send(session: VisitorSession, message: string, key: string) {
    const result = await httpRequest<ChatReply>('/v1/widget/messages', {
      ...options(session),
      method: 'POST',
      headers: { Authorization: `Bearer ${session.session_token}`, 'Idempotency-Key': key },
      body: JSON.stringify({ conversation_id: session.conversation_id, message, stream: false }),
    });
    if (
      !result ||
      !id(result.message_id) ||
      result.conversation_id !== session.conversation_id ||
      !['accepted', 'generating', 'completed', 'no_answer'].includes(result.status)
    )
      throw new ApiError(502, 'Не удалось прочитать ответ. Повторите отправку.');
    return result;
  },
  async contact(session: VisitorSession, input: ContactInput, key: string) {
    if (
      !validContactEmail(input.contact) ||
      input.consent !== true ||
      !id(input.message_id) ||
      !input.consent_version
    )
      throw new ApiError(400, 'Проверьте почту и согласие.');
    const result = await httpRequest<ContactReceipt>(
      `/v1/widget/conversations/${encodeURIComponent(session.conversation_id)}/contact-requests`,
      {
        ...options(session),
        method: 'POST',
        headers: { Authorization: `Bearer ${session.session_token}`, 'Idempotency-Key': key },
        body: JSON.stringify(input),
      },
    );
    if (!result || !id(result.request_id) || result.status !== 'received')
      throw new ApiError(502, 'Не удалось подтвердить отправку заявки. Повторите запрос.');
    return result;
  },
};
export function visitorError(failure: unknown) {
  if (!(failure instanceof ApiError)) return 'Не удалось выполнить запрос. Попробуйте ещё раз.';
  if (failure.status === 401) return 'Сессия чата истекла. Начните новый диалог.';
  if (failure.status === 403 || failure.status === 404) return 'Чат или сообщение недоступны.';
  if (failure.status === 422 && failure.code === 'consent_required')
    return 'Текст согласия изменился. Начните новый диалог, чтобы ознакомиться с актуальными условиями.';
  if (failure.status === 422) return 'Сейчас бот не может ответить. Попробуйте позже.';
  if (failure.status === 429) return 'Слишком много запросов. Подождите и повторите попытку.';
  if (failure.status === 409) return 'Заявка или сообщение уже обработаны. Обновите диалог.';
  return failure.message;
}
