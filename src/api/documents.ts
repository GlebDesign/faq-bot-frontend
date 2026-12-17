import { ApiError, httpRequest } from '../api';
import { getCSRF } from '../auth/api';
import { cabinetMutation, listPages } from './cabinet';

export const documentStatuses = {
  pending: 'Ожидает обработки',
  processing: 'Обрабатывается',
  ready: 'Обработан',
  failed: 'Ошибка обработки',
  deleting: 'Удаляется',
  deleted: 'Удалён',
} as const;
export type KnowledgeDocument = {
  id: string;
  agent_id: string;
  name: string;
  version: number;
  knowledge_revision: number;
  status: keyof typeof documentStatuses;
  error_code: string | null;
};
export type DocumentJob = {
  id: string;
  status: 'pending' | 'queued' | 'processing' | 'completed' | 'failed' | 'dead_lettered';
  error_code: string | null;
};
const uuid = (value: unknown) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
function validate(value: KnowledgeDocument, agent?: string): KnowledgeDocument {
  if (
    !value ||
    !uuid(value.id) ||
    !uuid(value.agent_id) ||
    (agent && value.agent_id !== agent) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    [...value.name].length > 200 ||
    !Number.isSafeInteger(value.version) ||
    value.version < 1 ||
    !Number.isSafeInteger(value.knowledge_revision) ||
    value.knowledge_revision < 1 ||
    !Object.hasOwn(documentStatuses, value.status) ||
    (value.error_code !== null && typeof value.error_code !== 'string')
  )
    throw new ApiError(502, 'Не удалось прочитать материал. Повторите загрузку.');
  return value;
}
function job(value: DocumentJob): DocumentJob {
  if (
    !value ||
    !uuid(value.id) ||
    !['pending', 'queued', 'processing', 'completed', 'failed', 'dead_lettered'].includes(
      value.status,
    ) ||
    (value.error_code !== null && typeof value.error_code !== 'string')
  )
    throw new ApiError(502, 'Не удалось прочитать состояние обработки.');
  return value;
}
export const documentFileTypes: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/plain',
};
export function documentFileError(file: File) {
  if (!Object.hasOwn(documentFileTypes, file.name.split('.').pop()?.toLowerCase() ?? ''))
    return 'Выберите PDF, DOCX, TXT или MD.';
  if (!file.size) return 'Выбран пустой файл.';
  if (file.size > 10 * 1024 * 1024) return 'Размер файла не должен превышать 10 МиБ.';
  if ([...file.name].length > 200) return 'Сократите имя файла до 200 символов.';
  return '';
}
export const documentsApi = {
  async list(agent: string, signal?: AbortSignal) {
    return (
      await listPages<KnowledgeDocument>(
        `/v1/agents/${encodeURIComponent(agent)}/documents`,
        signal,
      )
    ).map((item) => validate(item, agent));
  },
  async get(id: string, agent: string, signal?: AbortSignal) {
    const value = validate(
      await httpRequest<KnowledgeDocument>(`/v1/documents/${encodeURIComponent(id)}`, { signal }),
      agent,
    );
    if (value.id !== id) throw new ApiError(502, 'Сервер вернул другой материал.');
    return value;
  },
  async create(agent: string, name: string, text: string, key: string) {
    if (
      !name.trim() ||
      [...name].length > 200 ||
      !text.trim() ||
      [...text].length > 200000 ||
      name.includes('\0') ||
      text.includes('\0')
    )
      throw new ApiError(400, 'Проверьте название и содержание материала.');
    return validate(
      await cabinetMutation<KnowledgeDocument>(
        `/v1/agents/${encodeURIComponent(agent)}/documents`,
        'POST',
        key,
        { name, text },
      ),
      agent,
    );
  },
  async upload(agent: string, file: File, key: string) {
    const error = documentFileError(file);
    if (error) throw new ApiError(400, error);
    const type = documentFileTypes[file.name.split('.').pop()!.toLowerCase()];
    const body = new FormData();
    body.append('file', new Blob([file], { type }), file.name);
    const csrf = await getCSRF();
    return validate(
      await httpRequest<KnowledgeDocument>(
        `/v1/agents/${encodeURIComponent(agent)}/documents/upload`,
        {
          method: 'POST',
          body,
          headers: { 'X-CSRF-Token': csrf, 'Idempotency-Key': key },
        },
      ),
      agent,
    );
  },
  async retry(id: string, key: string) {
    return job(
      await cabinetMutation<DocumentJob>(
        `/v1/documents/${encodeURIComponent(id)}/reindex`,
        'POST',
        key,
      ),
    );
  },
  async job(id: string, signal?: AbortSignal) {
    const value = job(
      await httpRequest<DocumentJob>(`/v1/jobs/${encodeURIComponent(id)}`, { signal }),
    );
    if (value.id !== id) throw new ApiError(502, 'Сервер вернул другое задание.');
    return value;
  },
};
export function documentError(error: unknown) {
  if (!(error instanceof ApiError)) return 'Не удалось выполнить запрос. Попробуйте ещё раз.';
  if (error.status === 503) return 'Загрузка материалов временно недоступна. Попробуйте позже.';
  if (error.status === 413) return 'Размер файла не должен превышать 10 МиБ.';
  if (error.status === 415) return 'Формат файла не поддерживается.';
  if (error.status === 409)
    return 'Материал уже изменён или эта операция недоступна. Обновите список.';
  if (error.status === 401) return 'Сессия истекла. Войдите снова.';
  if (error.status === 403) return 'Недостаточно прав для работы с материалами.';
  if (error.status === 404) return 'Материал или проект недоступен.';
  return error.message;
}
