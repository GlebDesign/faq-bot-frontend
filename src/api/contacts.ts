import { ApiError, httpRequest } from '../api';
import { cabinetMutation, listPages } from './cabinet';

// Implemented cabinet REST, backend dev 3df67e9. Public messages remain planned.
export const contactStatuses = {
  new: 'Новая',
  in_progress: 'В работе',
  closed: 'Закрыта',
} as const;
export type ContactStatus = keyof typeof contactStatuses;
export type ContactRequest = {
  id: string;
  agent_id: string;
  conversation_id: string;
  message_id: string;
  contact?: string;
  consent_version: string;
  status: ContactStatus;
  created_at: string;
};
export const contactEmailPattern =
  /^[A-Za-z0-9_+%-]+(\.[A-Za-z0-9_+%-]+)*@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
export function validContactEmail(value: string) {
  return value.length <= 254 && contactEmailPattern.test(value);
}
function validate(value: ContactRequest): ContactRequest {
  if (
    !value ||
    !['id', 'agent_id', 'conversation_id', 'message_id'].every(
      (key) =>
        typeof value[key as keyof ContactRequest] === 'string' &&
        /^[A-Za-z0-9_-]{1,80}$/.test(value[key as keyof ContactRequest]!),
    ) ||
    typeof value.consent_version !== 'string' ||
    !value.consent_version ||
    !Object.hasOwn(contactStatuses, value.status) ||
    !Number.isFinite(Date.parse(value.created_at)) ||
    (Object.hasOwn(value, 'contact') &&
      (typeof value.contact !== 'string' || !validContactEmail(value.contact)))
  )
    throw new ApiError(502, 'Не удалось прочитать заявку. Повторите загрузку.');
  // Whitelist the DTO. The contact is intentionally optional after its retention period.
  return {
    id: value.id,
    agent_id: value.agent_id,
    conversation_id: value.conversation_id,
    message_id: value.message_id,
    ...(value.contact === undefined ? {} : { contact: value.contact }),
    consent_version: value.consent_version,
    status: value.status,
    created_at: value.created_at,
  };
}
const collection = '/v1/contact-requests';
export const contactsApi = {
  async list(signal?: AbortSignal) {
    return (await listPages<ContactRequest>(collection, signal)).map(validate);
  },
  async get(id: string, signal?: AbortSignal) {
    return validate(
      await httpRequest<ContactRequest>(`${collection}/${encodeURIComponent(id)}`, { signal }),
    );
  },
  async update(id: string, status: 'in_progress' | 'closed', key: string) {
    validate(
      await cabinetMutation<ContactRequest>(
        `${collection}/${encodeURIComponent(id)}`,
        'PATCH',
        key,
        { status },
      ),
    );
    return this.get(id);
  },
};
