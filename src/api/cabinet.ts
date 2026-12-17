import { ApiError, httpRequest } from '../api';
import { getCSRF } from '../auth/api';

export function operationKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

export async function listPages<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const page: { items: T[]; next_cursor: string | null } = await httpRequest(`${path}?${query}`, {
      signal,
    });
    if (
      !Array.isArray(page?.items) ||
      (page.next_cursor !== null &&
        (typeof page.next_cursor !== 'string' || !page.next_cursor || seen.has(page.next_cursor)))
    ) {
      throw new ApiError(502, 'Сервер вернул некорректный список.');
    }
    items.push(...page.items);
    cursor = page.next_cursor;
    if (cursor) seen.add(cursor);
  } while (cursor !== null);
  return items;
}

export async function cabinetMutation<T>(
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  key?: string,
  data?: object,
  options: { timeoutMs?: number } = {},
) {
  const csrf = await getCSRF();
  return httpRequest<T>(path, {
    ...options,
    method,
    headers: { 'X-CSRF-Token': csrf, ...(key ? { 'Idempotency-Key': key } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
}

export function cabinetError(error: unknown) {
  if (!(error instanceof ApiError)) return 'Не удалось выполнить запрос.';
  switch (error.status) {
    case 401:
      return 'Сессия истекла. Войдите снова.';
    case 403:
      return 'Недостаточно прав для этого действия.';
    case 404:
      return 'Данные не найдены или недоступны.';
    case 409:
      return 'Запрос конфликтует с сохранённым действием или статусом.';
    default:
      return error.message;
  }
}
