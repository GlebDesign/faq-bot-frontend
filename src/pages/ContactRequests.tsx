import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { contactsApi, contactStatuses } from '../api/contacts';
import type { ContactRequest, ContactStatus } from '../api/contacts';
import { ApiError } from '../api';
import { cabinetError, operationKey } from '../api/cabinet';
import { useRetry } from '../api/retry';
import { useSession } from '../auth/AuthProvider';
import { useStore } from '../store';
import { Button, Empty, Heading, Panel, SearchField, Select } from '../ui';
const date = (value: string) => new Date(value).toLocaleString('ru-RU');
function Status({ status }: { status: ContactStatus }) {
  return (
    <span
      className={`ticket-status ticket-status--${status === 'closed' ? 'resolved' : status === 'in_progress' ? 'in-progress' : 'new'}`}
    >
      {contactStatuses[status]}
    </span>
  );
}
export function ContactRequests() {
  const { user } = useSession();
  return <Requests key={`${user?.id}:${user?.accountId}:${user?.role}`} />;
}
function Requests() {
  const { db } = useStore();
  const [items, setItems] = useState<ContactRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [project, setProject] = useState('');
  const [selected, setSelected] = useState('');
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setError('');
    setItems([]);
    contactsApi
      .list(request.signal)
      .then((value) => {
        if (!request.signal.aborted) setItems(value);
      })
      .catch((failure) => {
        if (!request.signal.aborted) setError(cabinetError(failure));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [version]);
  const projectName = (id: string) =>
    db.projects.find((item) => item.id === id)?.name || `Проект ${id.slice(0, 8)}`;
  const query = search.trim().toLocaleLowerCase('ru');
  const visible = items.filter(
    (item) =>
      (filter === 'all' || item.status === filter) &&
      (!project || item.agent_id === project) &&
      `${item.contact ?? ''} ${item.id} ${projectName(item.agent_id)}`
        .toLocaleLowerCase('ru')
        .includes(query),
  );
  const chosen = visible.find((item) => item.id === selected) || visible[0];
  const update = (value: ContactRequest) =>
    setItems((old) => old.map((item) => (item.id === value.id ? value : item)));
  return (
    <div className="account-page contact-requests">
      <Heading
        title="Заявки на связь"
        sub="Контакты посетителей, которые попросили связаться с ними"
        action={
          <Button variant="secondary" onClick={() => setVersion((v) => v + 1)} disabled={loading}>
            <RefreshCw size={16} />
            Обновить
          </Button>
        }
      />
      <div
        className={`contact-requests__workspace ${mobile && chosen ? 'contact-requests__workspace--details' : ''}`}
      >
        <Panel className="contact-requests__list">
          <SearchField
            value={search}
            onChange={(value) => {
              setSearch(value);
              setMobile(false);
            }}
            placeholder="Поиск по почте или проекту"
          />
          <Select
            aria-label="Проект заявки"
            value={project}
            onValueChange={(value) => {
              setProject(value);
              setSelected('');
              setMobile(false);
            }}
          >
            <option value="">Все проекты</option>
            {[...new Set(items.map((item) => item.agent_id))].map((id) => (
              <option key={id} value={id}>
                {projectName(id)}
              </option>
            ))}
          </Select>
          <div className="filter-pills" aria-label="Статус заявок">
            {[['all', 'Все'], ...Object.entries(contactStatuses)].map(([key, label]) => (
              <button
                type="button"
                className={`filter-pills__button ${filter === key ? 'filter-pills__button--selected' : ''}`}
                aria-pressed={filter === key}
                key={key}
                onClick={() => {
                  setFilter(key);
                  setMobile(false);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {loading ? (
            <p role="status">Загружаем заявки…</p>
          ) : error ? (
            <>
              <p role="alert">{error}</p>
              <Button variant="secondary" onClick={() => setVersion((v) => v + 1)}>
                Повторить загрузку
              </Button>
            </>
          ) : !visible.length ? (
            <Empty title={items.length ? 'Ничего не найдено' : 'Заявок пока нет'}>
              <p className="text text--muted">
                {items.length
                  ? 'Попробуйте другие фильтры.'
                  : 'Здесь появятся заявки, оставленные посетителями в виджете.'}
              </p>
            </Empty>
          ) : (
            <div className="contact-requests__rows">
              {visible.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`contact-requests__row ${chosen?.id === item.id ? 'contact-requests__row--selected' : ''}`}
                  aria-pressed={chosen?.id === item.id}
                  onClick={() => {
                    setSelected(item.id);
                    setMobile(true);
                  }}
                >
                  <strong>{item.contact || 'Контакт недоступен'}</strong>
                  <Status status={item.status} />
                  <span className="text text--small text--muted">{projectName(item.agent_id)}</span>
                  <time className="text text--small text--muted">{date(item.created_at)}</time>
                </button>
              ))}
            </div>
          )}
        </Panel>
        <Panel className="contact-requests__details">
          {!loading && !error && chosen ? (
            <RequestDetail
              key={chosen.id}
              id={chosen.id}
              project={projectName(chosen.agent_id)}
              onUpdate={update}
              onBack={() => setMobile(false)}
            />
          ) : (
            <Empty title="Выберите заявку">
              <p className="text text--muted">
                Здесь появятся контакт посетителя и статус обработки.
              </p>
            </Empty>
          )}
        </Panel>
      </div>
    </div>
  );
}
function RequestDetail({
  id,
  project,
  onUpdate,
  onBack,
}: {
  id: string;
  project: string;
  onUpdate: (value: ContactRequest) => void;
  onBack: () => void;
}) {
  const { user } = useSession();
  const { toast } = useStore();
  const canManage = user?.role === 'owner' || user?.role === 'admin';
  const [item, setItem] = useState<ContactRequest>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const [pending, setPending] = useRetry<{ key: string; status: 'in_progress' | 'closed' }>(
    `faq-contact-status:${user?.accountId}:${user?.id}:${id}`,
  );
  useEffect(() => {
    mounted.current = true;
    const request = new AbortController();
    setItem(undefined);
    setError('');
    setLoading(true);
    contactsApi
      .get(id, request.signal)
      .then((value) => {
        if (!request.signal.aborted) setItem(value);
      })
      .catch((failure) => {
        if (!request.signal.aborted) setError(cabinetError(failure));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => {
      mounted.current = false;
      request.abort();
    };
  }, [id, version]);
  async function change(status: 'in_progress' | 'closed') {
    if (busyRef.current) return;
    const action = pending ?? { key: operationKey(), status };
    setPending(action);
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const value = await contactsApi.update(id, action.status, action.key);
      if (!mounted.current) return;
      setItem(value);
      onUpdate(value);
      setPending(undefined, action.key);
      toast('Статус заявки обновлён');
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof ApiError && [401, 403, 404].includes(failure.status))
          setItem(undefined);
        if (failure instanceof ApiError && [400, 401, 403, 404, 409].includes(failure.status))
          setPending(undefined, action.key);
        setError(cabinetError(failure));
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <div className="contact-requests__content">
      <button className="contact-requests__back text-link" onClick={onBack}>
        <ArrowLeft size={17} />К заявкам
      </button>
      {loading && <p role="status">Загружаем заявку…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <Button variant="secondary" onClick={() => setVersion((v) => v + 1)}>
            Обновить заявку
          </Button>
        </div>
      )}
      {item && (
        <>
          <div className="layout-row layout-row--between">
            <h2>Заявка на связь</h2>
            <Status status={item.status} />
          </div>
          <p className="text text--muted">{project}</p>
          <dl className="contact-requests__metadata">
            <div>
              <dt>Почта посетителя</dt>
              <dd>
                {item.contact ? (
                  <a className="text-link" href={`mailto:${encodeURIComponent(item.contact)}`}>
                    {item.contact}
                  </a>
                ) : (
                  'Контакт больше недоступен'
                )}
              </dd>
            </div>
            <div>
              <dt>Дата заявки</dt>
              <dd>{date(item.created_at)}</dd>
            </div>
          </dl>
          {canManage && (
            <div className="contact-requests__actions">
              {pending ? (
                <Button disabled={busy} onClick={() => void change(pending.status)}>
                  {busy ? 'Обновляем…' : 'Повторить изменение статуса'}
                </Button>
              ) : (
                <>
                  {item.status === 'new' && (
                    <Button disabled={busy} onClick={() => void change('in_progress')}>
                      Взять в работу
                    </Button>
                  )}
                  {item.status !== 'closed' && (
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void change('closed')}
                    >
                      Закрыть заявку
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          <details className="contact-requests__ids">
            <summary>Данные заявки</summary>
            <dl className="contact-requests__metadata">
              {[
                ['ID заявки', item.id],
                ['ID диалога', item.conversation_id],
                ['ID сообщения', item.message_id],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      )}
      {!loading && !item && !error && <Empty title="Заявка недоступна" />}
    </div>
  );
}
