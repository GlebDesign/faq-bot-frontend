import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Paperclip, Plus } from 'lucide-react';
import { useStore } from '../store';
import { Button, Empty, Field, Heading, Modal, Panel, SearchField, Select } from '../ui';
import type { Ticket } from '../types';
import { useSession } from '../auth/AuthProvider';
import { cabinetError, operationKey } from '../api/cabinet';
import { useRetry } from '../api/retry';
import { supportApi, supportCategories } from '../api/support';
import type { SupportInput } from '../api/support';
import { ticketView, useSupportTickets } from '../hooks/useSupportTickets';
import { OperatorRequestLink } from '../components/OperatorRequestLink';

const categories = [
  'Техническая проблема',
  'Вопрос по интеграции',
  'Партнёрское подключение',
  'Размещение на серверах клиента',
  'Другой вопрос',
];
const isClosed = (t: Ticket) => t.status === 'Решена' || t.status === 'Закрыта';
const ticketNumber = (t: Ticket) => (t.number ? `#${t.number}` : `#${t.id.slice(0, 6)}`);

function TicketStatus({ ticket }: { ticket: Ticket }) {
  return (
    <span
      className={`ticket-status ${isClosed(ticket) ? 'ticket-status--resolved' : ticket.status === 'В работе' ? 'ticket-status--in-progress' : 'ticket-status--new'}`}
    >
      {ticket.status}
    </span>
  );
}

export function Support() {
  const { db, update, toast } = useStore();
  const { user } = useSession();
  const collection = useSupportTickets();
  const { remote, upsert } = collection;
  const [pending, savePending] = useRetry<{ key: string; input: SupportInput }>(
    `faq-support-create:${user?.accountId}:${user?.id}`,
  );
  const [create, setCreate] = useState(!!pending);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [detail, setDetail] = useState<{
    id: string;
    loading: boolean;
    error: string;
    item?: Ticket;
  }>({ id: '', loading: false, error: '' });
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState('');
  const [mobileDetails, setMobileDetails] = useState(false);
  const [formError, setFormError] = useState('');
  const projectName = (t: Ticket) =>
    db.projects.find((p) => p.id === t.projectId)?.name ||
    (t.projectId ? 'Проект удалён' : 'Без проекта');
  const query = search.trim().toLocaleLowerCase('ru');
  const tickets = collection.items.filter(
    (t) =>
      (filter === 'all' || (filter === 'closed' ? isClosed(t) : t.status === 'В работе')) &&
      `${ticketNumber(t)} ${t.title} ${projectName(t)} ${t.category}`
        .toLocaleLowerCase('ru')
        .includes(query),
  );
  const candidate = tickets.find((t) => t.id === selected) || tickets[0];
  const candidateId = candidate?.id;
  useEffect(() => {
    if (!remote || !candidateId) return;
    const controller = new AbortController();
    setDetail({ id: candidateId, loading: true, error: '' });
    supportApi
      .get(candidateId, controller.signal)
      .then((item) => {
        if (!controller.signal.aborted) {
          upsert(item);
          setDetail({ id: candidateId, loading: false, error: '', item: ticketView(item) });
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setDetail({ id: candidateId, loading: false, error: cabinetError(failure) });
      });
    return () => controller.abort();
  }, [remote, candidateId, detailAttempt, upsert]);
  const chosen = remote
    ? detail.id === candidateId && !detail.loading && !detail.error
      ? detail.item
      : undefined
    : candidate;
  const draftParts = pending?.input.description.split('\n\n') ?? [];
  const closeForm = () => {
    if (!busyRef.current) setCreate(false);
  };
  const events = chosen?.history?.length
    ? chosen.history
    : chosen
      ? [
          {
            date: chosen.created,
            title: 'Заявка создана',
            body: 'Обращение сохранено.',
          },
        ]
      : [];

  return (
    <div className="account-page support">
      <Heading
        title="Поддержка"
        sub="Заявки, статусы и история обращений"
        action={
          <Button
            onClick={() => {
              setFormError('');
              setCreate(true);
            }}
          >
            <Plus size={16} />
            Создать заявку
          </Button>
        }
      />
      <div
        className={`support__workspace ${mobileDetails && candidate ? 'support__workspace--show-details' : ''}`}
      >
        <Panel className="support__list">
          <div className="support__heading">
            <h2>Мои заявки</h2>
            <span className="text text--muted">{collection.items.length}</span>
          </div>
          <SearchField
            value={search}
            onChange={(value) => {
              setSearch(value);
              setMobileDetails(false);
            }}
            placeholder="Поиск по заявкам"
          />
          <div className="filter-pills" aria-label="Фильтр заявок">
            {[
              ['all', 'Все'],
              ['progress', 'В работе'],
              ['closed', 'Закрытые'],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={
                  filter === value
                    ? 'filter-pills__button filter-pills__button--selected'
                    : 'filter-pills__button'
                }
                aria-pressed={filter === value}
                onClick={() => {
                  setFilter(value);
                  setMobileDetails(false);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="support__tickets">
            <div className="support__table-heading" aria-hidden="true">
              <span>Заявка</span>
              <span>Статус</span>
              <span>Обновлено</span>
            </div>
            {tickets.map((t) => (
              <button
                type="button"
                key={t.id}
                className={`support__ticket ${candidate?.id === t.id ? 'support__ticket--selected' : ''}`}
                aria-label={`${t.title} · ${projectName(t)} · ${t.status}`}
                aria-pressed={candidate?.id === t.id}
                onClick={() => {
                  setSelected(t.id);
                  setMobileDetails(true);
                }}
              >
                <span className="support__ticket-copy">
                  <strong>{t.title}</strong>
                  <span className="text text--small text--muted">
                    {ticketNumber(t)} · {projectName(t)}
                  </span>
                </span>
                <TicketStatus ticket={t} />
                <span className="support__updated">{t.updated || t.created}</span>
              </button>
            ))}
            {collection.status === 'loading' && <p role="status">Загружаем заявки…</p>}
            {collection.status === 'error' && (
              <>
                <p role="alert">{collection.error}</p>
                <Button variant="secondary" onClick={collection.refresh}>
                  Повторить загрузку
                </Button>
              </>
            )}
            {collection.status === 'ready' && !tickets.length && (
              <Empty title={search || filter !== 'all' ? 'Ничего не найдено' : 'Заявок пока нет'}>
                <p className="text text--small text--muted">
                  {search || filter !== 'all'
                    ? 'Попробуйте другой запрос или сбросьте фильтры.'
                    : 'Создайте заявку, чтобы обратиться в поддержку.'}
                </p>
                {(search || filter !== 'all') && (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setSearch('');
                      setFilter('all');
                    }}
                  >
                    Сбросить фильтры
                  </Button>
                )}
              </Empty>
            )}
          </div>
          <p className="support__footer text text--small text--muted">
            Показано {tickets.length} из {collection.items.length} заявок
          </p>
        </Panel>
        <Panel className="support__details">
          {remote && candidate && (detail.id !== candidateId || detail.loading) ? (
            <p role="status">Загружаем заявку…</p>
          ) : remote && candidate && detail.error ? (
            <>
              <p role="alert">{detail.error}</p>
              <Button onClick={() => setDetailAttempt((value) => value + 1)}>
                Повторить загрузку заявки
              </Button>
              <button className="support__back text-link" onClick={() => setMobileDetails(false)}>
                К заявкам
              </button>
            </>
          ) : chosen ? (
            <div key={chosen.id} className="support__content">
              <button className="support__back text-link" onClick={() => setMobileDetails(false)}>
                <ArrowLeft size={18} />К заявкам
              </button>
              {remote && (
                <Button variant="secondary" onClick={() => setDetailAttempt((value) => value + 1)}>
                  Обновить статус
                </Button>
              )}
              <div className="support__topline">
                <strong className="text text--muted">{ticketNumber(chosen)}</strong>
                <TicketStatus ticket={chosen} />
              </div>
              <div className="support__ticket-heading">
                <h2>{chosen.title}</h2>
                <p className="text text--muted">{chosen.category}</p>
              </div>
              <dl className="support__metadata">
                <div>
                  <dt>Проект:</dt>
                  <dd>{projectName(chosen)}</dd>
                </div>
                <div>
                  <dt>Создана:</dt>
                  <dd>{chosen.created}</dd>
                </div>
              </dl>
              <div className="support__description">
                <h3>Описание</h3>
                <p className="text text--pre-wrap">{chosen.description}</p>
                {remote && <OperatorRequestLink id={chosen.id} kind="support" />}
              </div>
              {chosen.attachment && (
                <div className="support__attachment">
                  <Paperclip size={20} />
                  <span>
                    {chosen.attachment}
                    {chosen.attachmentSize
                      ? ` · ${Math.ceil(chosen.attachmentSize / 1024).toLocaleString('ru-RU')} КБ`
                      : ''}
                  </span>
                </div>
              )}
              <div className="support__history">
                <h3>История заявки</h3>
                <ol className="ticket-timeline">
                  {events.map((event, i) => (
                    <li
                      key={`${i}-${event.date}`}
                      className={
                        i === events.length - 1 && event.title === 'Ответ поддержки'
                          ? 'ticket-timeline__item ticket-timeline__item--reply'
                          : ''
                      }
                    >
                      <div>
                        <time className="text text--small text--muted">{event.date}</time>
                        <strong>{event.title}</strong>
                        <p className="text text--muted">
                          {event.body.startsWith('Обращение сохранено в демо-кабинете.')
                            ? 'Обращение сохранено.'
                            : event.body}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          ) : (
            <Empty title="Выберите заявку">
              <p className="text text--small text--muted">
                Здесь появятся описание и история обращения.
              </p>
            </Empty>
          )}
        </Panel>
      </div>
      {create && (
        <Modal title="Создать заявку" onClose={closeForm}>
          <form
            key={pending?.key ?? 'new'}
            onSubmit={async (e) => {
              e.preventDefault();
              if (busyRef.current) return;
              const f = new FormData(e.currentTarget);
              const attachment = f.get('attachment') as File;
              if (attachment?.size > 25 * 1024 * 1024) {
                setFormError('Вложение должно быть до 25 МБ');
                return;
              }
              const title = pending ? draftParts[0] : String(f.get('title')).trim();
              const description = pending
                ? draftParts.slice(1).join('\n\n')
                : String(f.get('description')).trim();
              if (!title || !description) {
                setFormError('Укажите тему и описание проблемы.');
                return;
              }
              if (remote) {
                const input = pending?.input ?? {
                  category: (Object.entries(supportCategories).find(
                    ([, label]) => label === f.get('category'),
                  )?.[0] ?? 'other') as SupportInput['category'],
                  agent_id: String(f.get('project') || '') || null,
                  description: `${title}\n\n${description}`,
                };
                if ([...input.description].length > 5000) {
                  setFormError('Тема и описание вместе должны быть не длиннее 5000 символов.');
                  return;
                }
                const key = pending?.key ?? operationKey();
                savePending({ key, input });
                busyRef.current = true;
                setBusy(true);
                setFormError('');
                try {
                  const item = await supportApi.create(input, key);
                  collection.upsert(item);
                  savePending(undefined, key);
                  setSelected(item.id);
                  setFilter('all');
                  setSearch('');
                  setCreate(false);
                  setMobileDetails(true);
                  toast('Заявка отправлена');
                } catch (failure) {
                  setFormError(cabinetError(failure));
                } finally {
                  busyRef.current = false;
                  setBusy(false);
                }
                return;
              }
              const id = crypto.randomUUID();
              const now = new Date().toLocaleString('ru-RU', {
                day: 'numeric',
                month: 'long',
                hour: '2-digit',
                minute: '2-digit',
              });
              if (
                update((d) => {
                  d.tickets.unshift({
                    id,
                    number: Math.max(1042, ...d.tickets.map((t) => t.number || 0)) + 1,
                    title,
                    category: String(f.get('category')),
                    description,
                    projectId: String(f.get('project') || ''),
                    attachment: attachment?.size ? attachment.name : undefined,
                    attachmentSize: attachment?.size || undefined,
                    status: 'Новая',
                    created: now,
                    updated: 'Сегодня',
                    history: [
                      {
                        date: now,
                        title: 'Заявка создана',
                        body: 'Обращение сохранено.',
                      },
                    ],
                  });
                })
              ) {
                setSelected(id);
                setFilter('all');
                setSearch('');
                setCreate(false);
                setMobileDetails(true);
                toast('Заявка сохранена');
              }
            }}
          >
            <fieldset className="support__form-fields" disabled={busy || (remote && !!pending)}>
              <Field
                label="Тема заявки"
                name="title"
                required
                maxLength={120}
                defaultValue={draftParts[0] ?? ''}
              />
              <label className="field">
                <span>Категория</span>
                <Select
                  name="category"
                  aria-label="Категория"
                  defaultValue={pending ? supportCategories[pending.input.category] : categories[0]}
                  disabled={busy || (remote && !!pending)}
                >
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Select>
              </label>
              <label className="field">
                <span>Описание проблемы</span>
                <textarea
                  name="description"
                  required
                  rows={4}
                  maxLength={remote ? 5000 : 10000}
                  defaultValue={draftParts.slice(1).join('\n\n')}
                />
              </label>
              <label className="field">
                <span>Проект (необязательно)</span>
                <Select
                  name="project"
                  aria-label="Проект (необязательно)"
                  defaultValue={pending?.input.agent_id ?? ''}
                  disabled={busy || (remote && !!pending)}
                >
                  <option value="">Без проекта</option>
                  {db.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </label>
              {!remote && <Field label="Вложение (до 25 МБ)" name="attachment" type="file" />}
            </fieldset>
            {formError && (
              <p className="text text--error" role="alert">
                {formError}
              </p>
            )}
            <Button disabled={busy}>
              {busy ? 'Отправляем…' : pending ? 'Повторить отправку' : 'Отправить заявку'}
            </Button>
            {remote && pending && !busy && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  savePending(undefined, pending.key);
                  setFormError('');
                }}
              >
                Заполнить новую заявку
              </Button>
            )}
          </form>
        </Modal>
      )}
    </div>
  );
}
