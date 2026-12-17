import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowRight, FileText, RefreshCw, Type, Upload } from 'lucide-react';
import { ApiError } from '../api';
import { documentsApi, documentStatuses, documentFileError, documentError } from '../api/documents';
import type { KnowledgeDocument, DocumentJob } from '../api/documents';
import { operationKey } from '../api/cabinet';
import { useRetry } from '../api/retry';
import { useSession } from '../auth/AuthProvider';
import { Badge, Button, Empty, Field, Heading, Modal, Panel, SearchField } from '../ui';

type Submission = { key: string } & (
  | { kind: 'text'; name: string; text: string }
  | { kind: 'file'; name: string; size: number; hash: string }
);
const inProgress = (item: KnowledgeDocument) =>
  ['pending', 'processing', 'deleting'].includes(item.status);
async function digest(file: File) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
}
export function ServerMaterials(props: { adding?: boolean; processing?: boolean }) {
  const { id = '' } = useParams();
  const { user } = useSession();
  return (
    <Workspace
      key={`${user?.id}:${user?.accountId}:${id}:${!!props.adding}:${!!props.processing}`}
      agent={id}
      {...props}
    />
  );
}
function Workspace({
  agent,
  adding = false,
  processing = false,
}: {
  agent: string;
  adding?: boolean;
  processing?: boolean;
}) {
  const { user } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const jobId = params.get('job');
  const canManage = user?.role === 'owner' || user?.role === 'admin';
  const [items, setItems] = useState<KnowledgeDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState<'text' | 'file'>();
  const [selected, setSelected] = useState<KnowledgeDocument>();
  const [detailError, setDetailError] = useState('');
  const [job, setJob] = useState<DocumentJob>();
  const detailRequest = useRef(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const scope = `${user?.accountId}:${user?.id}:${agent}`;
  const [retry, saveRetry] = useRetry<{ id: string; key: string }>(`faq-document-retry:${scope}`);
  const [submit, saveSubmit] = useRetry<Submission>(`faq-document-submit:${scope}`);
  const [showPending, setShowPending] = useState(!!submit);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    documentsApi
      .list(agent, request.signal)
      .then((result) => {
        if (!request.signal.aborted) setItems(result);
      })
      .catch((failure) => {
        if (!request.signal.aborted) {
          setError(documentError(failure));
          if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) setItems([]);
        }
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [agent, version]);
  const active =
    items.some(inProgress) || !!(job && ['pending', 'queued', 'processing'].includes(job.status));
  useEffect(() => {
    if (!active || error) return;
    const timer = setTimeout(() => setVersion((v) => v + 1), 3000);
    return () => clearTimeout(timer);
  }, [active, error, version]);
  useEffect(() => {
    if (!jobId) return;
    const request = new AbortController();
    documentsApi
      .job(jobId, request.signal)
      .then((value) => {
        if (!request.signal.aborted) setJob(value);
      })
      .catch((failure) => {
        if (!request.signal.aborted) setError(documentError(failure));
      });
    return () => request.abort();
  }, [jobId, version]);
  async function reindex(id: string) {
    if (busyRef.current) return;
    const action = retry ?? { id, key: operationKey() };
    saveRetry(action);
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await documentsApi.retry(action.id, action.key);
      saveRetry(undefined, action.key);
      navigate(`/app/projects/${agent}/processing?job=${encodeURIComponent(result.id)}`);
      setVersion((v) => v + 1);
    } catch (failure) {
      if (failure instanceof ApiError && [400, 401, 403, 404, 409].includes(failure.status))
        saveRetry(undefined, action.key);
      setError(documentError(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function open(item: KnowledgeDocument) {
    const request = ++detailRequest.current;
    setSelected(item);
    setDetailError('');
    try {
      const current = await documentsApi.get(item.id, agent);
      if (request === detailRequest.current) setSelected(current);
    } catch (failure) {
      if (request === detailRequest.current) setDetailError(documentError(failure));
    }
  }
  const visible = items.filter((item) =>
    item.name.toLocaleLowerCase('ru').includes(search.trim().toLocaleLowerCase('ru')),
  );
  const ready =
    items.length > 0 &&
    items.every((item) => item.status === 'ready') &&
    (!job || job.status === 'completed');
  return (
    <>
      <Heading
        title={
          processing
            ? 'Обработка материалов'
            : adding
              ? 'Добавьте материалы'
              : 'Загруженные материалы'
        }
        sub="Материалы проекта и состояние их обработки"
        action={
          <Button
            variant="secondary"
            disabled={loading || busy}
            onClick={() => setVersion((v) => v + 1)}
          >
            <RefreshCw size={16} />
            Обновить
          </Button>
        }
      />
      {processing && (
        <Panel>
          <h3>
            {ready
              ? 'Материалы обработаны'
              : active
                ? 'Материалы обрабатываются'
                : 'Состояние обработки'}
          </h3>
          <p className="text text--muted">
            {items.filter((item) => item.status === 'ready').length} из {items.length} материалов
            готовы
          </p>
          {job && (
            <p role="status">
              Задание:{' '}
              {
                {
                  pending: 'Ожидает обработки',
                  queued: 'В очереди',
                  processing: 'Обрабатывается',
                  completed: 'Завершено',
                  failed: 'Ошибка обработки',
                  dead_lettered: 'Обработка остановлена',
                }[job.status]
              }
            </p>
          )}
        </Panel>
      )}
      {canManage && (adding || (!loading && !error && !items.length)) && (
        <div className="layout-grid layout-grid--two materials__sources">
          <button
            className="panel source-card"
            onClick={() => {
              setMode('file');
              setShowPending(true);
            }}
          >
            <span className="avatar">
              <Upload size={22} />
            </span>
            <h3>Загрузить файл</h3>
            <p className="text text--small text--muted">PDF, DOCX, TXT, MD до 10 МиБ</p>
            <span className="text-link">Выбрать файл →</span>
          </button>
          <button
            className="panel source-card"
            onClick={() => {
              setMode('text');
              setShowPending(true);
            }}
          >
            <span className="avatar">
              <Type size={22} />
            </span>
            <h3>Добавить текст</h3>
            <p className="text text--small text--muted">
              Информация о компании и ответы на вопросы
            </p>
            <span className="text-link">Открыть редактор →</span>
          </button>
        </div>
      )}
      {submit && !showPending && (
        <Panel>
          <p>Осталась неподтверждённая отправка материала.</p>
          <Button onClick={() => setShowPending(true)}>Продолжить отправку</Button>
        </Panel>
      )}
      {loading && <p role="status">Загружаем материалы…</p>}
      {error && (
        <Panel>
          <p role="alert">{error}</p>
          <Button variant="secondary" onClick={() => setVersion((v) => v + 1)}>
            Повторить загрузку
          </Button>
        </Panel>
      )}
      {retry && (
        <Panel>
          <p>Повторная обработка ещё не подтверждена.</p>
          <Button disabled={busy} onClick={() => void reindex(retry.id)}>
            Повторить запрос обработки
          </Button>
        </Panel>
      )}
      {!loading && !error && (
        <>
          {items.length > 0 && (
            <Panel className="toolbar">
              <SearchField value={search} onChange={setSearch} placeholder="Поиск по материалам…" />
              {canManage && !adding && (
                <Link className="button button--primary" to={`/app/projects/${agent}/sources`}>
                  Добавить источник
                </Link>
              )}
            </Panel>
          )}
          <Panel className="data-table">
            <div className="data-table__scroll">
              <table>
                <thead>
                  <tr>
                    <th>Название</th>
                    <th>Статус</th>
                    <th>Версия</th>
                    <th>
                      <span className="sr-only">Действия</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <button className="plain-button" onClick={() => void open(item)}>
                          <FileText size={16} /> {item.name}
                        </button>
                      </td>
                      <td>
                        <Badge good={item.status === 'ready'}>
                          {documentStatuses[item.status]}
                        </Badge>
                      </td>
                      <td>{item.version}</td>
                      <td>
                        {canManage && (item.status === 'failed' || item.status === 'ready') && (
                          <Button
                            variant="secondary"
                            disabled={
                              busy ||
                              !!retry ||
                              (!!job && ['pending', 'queued', 'processing'].includes(job.status))
                            }
                            onClick={() => void reindex(item.id)}
                          >
                            <RefreshCw size={16} />
                            {item.status === 'ready' ? 'Переиндексировать' : 'Повторить обработку'}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!visible.length && (
              <Empty title={items.length ? 'Материалы не найдены' : 'Материалов пока нет'}>
                <p className="text text--muted">
                  {items.length
                    ? 'Измените поисковый запрос'
                    : 'Добавьте файл или текст, чтобы наполнить базу знаний'}
                </p>
              </Empty>
            )}
          </Panel>
          <div className="layout-row layout-row--end">
            <Link className="button button--secondary" to={`/app/projects/${agent}`}>
              К проекту
            </Link>
            <Link className="button button--primary" to={`/app/projects/${agent}/test`}>
              Проверить ответы <ArrowRight size={16} />
            </Link>
          </div>
        </>
      )}
      {(mode || submit) && showPending && canManage && (
        <MaterialForm
          key={scope}
          agent={agent}
          mode={submit?.kind ?? mode ?? 'text'}
          pending={submit}
          save={saveSubmit}
          close={() => {
            setMode(undefined);
            setShowPending(false);
          }}
          complete={() => {
            setMode(undefined);
            setShowPending(false);
            navigate(`/app/projects/${agent}/processing`);
            setVersion((v) => v + 1);
          }}
        />
      )}
      {selected && (
        <Modal
          title="Материал"
          onClose={() => {
            detailRequest.current++;
            setSelected(undefined);
          }}
        >
          <h3>{selected.name}</h3>
          <p>{documentStatuses[selected.status]}</p>
          <p className="text text--muted">
            Версия: {selected.version} · Ревизия знаний: {selected.knowledge_revision}
          </p>
          {detailError && <p role="alert">{detailError}</p>}
          <Button
            variant="secondary"
            onClick={() => {
              detailRequest.current++;
              setSelected(undefined);
            }}
          >
            Закрыть
          </Button>
        </Modal>
      )}
    </>
  );
}
function MaterialForm({
  agent,
  mode,
  pending,
  save,
  close,
  complete,
}: {
  agent: string;
  mode: 'text' | 'file';
  pending?: Submission;
  save: (value?: Submission, previousKey?: string) => void;
  close: () => void;
  complete: () => void;
}) {
  const [name, setName] = useState(pending?.kind === 'text' ? pending.name : '');
  const [text, setText] = useState(pending?.kind === 'text' ? pending.text : '');
  const [file, setFile] = useState<File>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  function choose(value?: File) {
    if (!value) return;
    const failure = documentFileError(value);
    setError(failure);
    setFile(failure ? undefined : value);
  }
  async function send() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    let action = pending;
    try {
      if (mode === 'file') {
        if (!file)
          throw new ApiError(
            400,
            pending ? 'Выберите исходный файл для повторной отправки.' : 'Сначала выберите файл.',
          );
        const hash = await digest(file);
        if (
          pending &&
          (pending.kind !== 'file' ||
            hash !== pending.hash ||
            file.name !== pending.name ||
            file.size !== pending.size)
        )
          throw new ApiError(
            400,
            'Для повтора выберите тот же файл с прежним именем и содержимым.',
          );
        action ??= { kind: 'file', key: operationKey(), name: file.name, size: file.size, hash };
        save(action);
        await documentsApi.upload(agent, file, action.key);
      } else {
        action ??= { kind: 'text', key: operationKey(), name, text };
        if (action.kind !== 'text') throw new Error('Invalid operation');
        save(action);
        await documentsApi.create(agent, action.name, action.text, action.key);
      }
      save(undefined, action.key);
      complete();
    } catch (failure) {
      if (
        action &&
        failure instanceof ApiError &&
        [400, 401, 403, 404, 409, 413, 415, 422].includes(failure.status) &&
        !(pending?.kind === 'file' && failure.status === 400)
      )
        save(undefined, action.key);
      setError(documentError(failure));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      title={mode === 'text' ? 'Добавить текст' : 'Загрузить файл'}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {mode === 'text' ? (
          <>
            <Field
              label="Название материала"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={200}
              disabled={busy || !!pending}
            />
            <label className="field">
              <span>Содержание</span>
              <textarea
                rows={8}
                required
                maxLength={200000}
                value={text}
                onChange={(event) => setText(event.target.value)}
                disabled={busy || !!pending}
              />
            </label>
          </>
        ) : (
          <>
            <input
              ref={input}
              type="file"
              className="sr-only"
              aria-label="Файл материала"
              accept=".pdf,.docx,.txt,.md"
              disabled={busy}
              onChange={(event) => choose(event.target.files?.[0])}
            />
            <button
              type="button"
              className="upload-zone"
              disabled={busy}
              onClick={() => input.current?.click()}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (!busy) choose(event.dataTransfer.files[0]);
              }}
            >
              <Upload size={28} />
              <h3>Перетащите файл сюда</h3>
              <span>PDF, DOCX, TXT, MD до 10 МиБ</span>
            </button>
            {pending?.kind === 'file' && <p>Для повтора выберите исходный файл: {pending.name}</p>}
            {file && (
              <p>
                {file.name} · {(file.size / 1024).toFixed(1)} КБ
              </p>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="layout-row layout-row--end">
          <Button type="button" variant="secondary" disabled={busy} onClick={close}>
            Закрыть
          </Button>
          <Button disabled={busy || (mode === 'file' && !file)}>
            {busy ? 'Отправляем…' : pending ? 'Повторить отправку' : 'Добавить материал'}
          </Button>
        </div>
        {pending && !busy && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              save(undefined, pending.key);
              setError('');
            }}
          >
            Изменить данные
          </Button>
        )}
      </form>
    </Modal>
  );
}
