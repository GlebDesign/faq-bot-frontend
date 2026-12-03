import { useEffect, useRef, useState } from 'react';
import { useSession } from '../auth/AuthProvider';
import { auditActions, auditApi } from '../api/audit';
import type { AuditEvent, AuditFilters } from '../api/audit';
import { ApiError } from '../api';
import { cabinetError } from '../api/cabinet';
import { Button, Empty, Field, Heading, Modal, Panel, Select } from '../ui';

const date = (value: string) => new Date(value).toLocaleString('ru-RU');
export function Audit() {
  const { user } = useSession();
  const allowed = user?.role === 'owner' || (user?.role === 'admin' && user.auditRead);
  const [filters, setFilters] = useState<AuditFilters>({});
  const [version, setVersion] = useState(0);
  const [items, setItems] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [formVersion, setFormVersion] = useState(0);
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<AuditEvent>();
  const [detailError, setDetailError] = useState('');
  const [detailVersion, setDetailVersion] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const load = async (after?: string) => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setLoading(true);
    setError('');
    if (!after) {
      setItems([]);
      setCursor(null);
    }
    try {
      const page = await auditApi.list(filters, after, request.signal);
      if (request.signal.aborted) return;
      setItems((previous) =>
        after
          ? [
              ...previous,
              ...page.items.filter((item) => !previous.some((entry) => entry.id === item.id)),
            ]
          : page.items,
      );
      setCursor(page.next_cursor);
    } catch (failure) {
      if (!request.signal.aborted) {
        if (failure instanceof ApiError && [401, 403].includes(failure.status)) {
          setItems([]);
          setCursor(null);
          setSelected('');
        }
        setError(cabinetError(failure));
      }
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  };
  useEffect(() => {
    if (allowed) void load();
    return () => controller.current?.abort();
  }, [filters, version, allowed]);
  useEffect(() => {
    setDetail(undefined);
    setDetailError('');
    if (!selected || !allowed) return;
    const request = new AbortController();
    auditApi
      .get(selected, request.signal)
      .then((item) => {
        if (!request.signal.aborted) setDetail(item);
      })
      .catch((failure) => {
        if (!request.signal.aborted) setDetailError(cabinetError(failure));
      });
    return () => request.abort();
  }, [selected, detailVersion, allowed]);
  return (
    <div className="account-page audit">
      <Heading title="Журнал действий" sub="История операций в вашей компании" />
      {!allowed ? (
        <Empty title="Нет доступа к журналу">
          <p>Просмотр доступен владельцу и администратору с правом чтения аудита.</p>
        </Empty>
      ) : (
        <>
          <Panel>
            <form
              key={formVersion}
              className="audit__filters"
              onSubmit={(event) => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                const from = String(data.get('from') || '');
                const to = String(data.get('to') || '');
                if (from && to && from > to) {
                  setFormError('Начало периода должно быть раньше окончания.');
                  return;
                }
                const next: AuditFilters = {};
                for (const key of ['action', 'outcome', 'actor', 'entity'] as const)
                  next[key] = String(data.get(key) || '').trim();
                if (from) next.from = new Date(`${from}T00:00:00`).toISOString();
                if (to) {
                  const end = new Date(`${to}T00:00:00`);
                  end.setDate(end.getDate() + 1);
                  next.to = end.toISOString();
                }
                setFormError('');
                setSelected('');
                setFilters(next);
              }}
              onReset={() => {
                setFormVersion((v) => v + 1);
                setFilters({});
                setFormError('');
                setSelected('');
              }}
            >
              <label className="field">
                <span>Действие</span>
                <Select name="action" aria-label="Действие" defaultValue="">
                  <option value="">Все действия</option>
                  {Object.entries(auditActions).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="field">
                <span>Результат</span>
                <Select name="outcome" aria-label="Результат" defaultValue="">
                  <option value="">Все</option>
                  <option value="success">Успешно</option>
                  <option value="denied">Отказано в доступе</option>
                  <option value="failure">Ошибка</option>
                  <option value="pending">Ожидает</option>
                </Select>
              </label>
              <Field label="С даты" name="from" type="date" />
              <Field label="По дату" name="to" type="date" />
              <details className="audit__advanced">
                <summary>Дополнительные фильтры</summary>
                <div className="audit__extra">
                  <Field label="ID участника или имя сервиса" name="actor" />
                  <Field label="ID объекта" name="entity" />
                </div>
              </details>
              <div className="audit__controls">
                <Button>Применить</Button>
                <Button type="reset" variant="secondary">
                  Сбросить
                </Button>
                <Button type="button" variant="secondary" onClick={() => setVersion((v) => v + 1)}>
                  Обновить
                </Button>
              </div>
              {formError && <p role="alert">{formError}</p>}
            </form>
          </Panel>
          <Panel>
            {loading && <p role="status">Загружаем события…</p>}
            {error && (
              <div role="alert">
                <p>{error}</p>
                <Button
                  variant="secondary"
                  onClick={() => void load(items.length ? (cursor ?? undefined) : undefined)}
                >
                  Повторить загрузку
                </Button>
              </div>
            )}
            {!!items.length && (
              <div className="audit__table-wrap">
                <table className="audit__table">
                  <thead>
                    <tr>
                      <th>Дата и время</th>
                      <th>Действие</th>
                      <th>Участник</th>
                      <th>Объект</th>
                      <th>
                        <span className="text--muted">Подробнее</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => (
                      <tr key={item.id}>
                        <td>{date(item.created_at)}</td>
                        <td>{auditActions[item.action] || item.action}</td>
                        <td>{item.actor_id === user?.id ? 'Вы' : item.actor_id || 'Сервис'}</td>
                        <td>
                          {(
                            {
                              agent: 'Проект',
                              widget: 'Виджет',
                              support_ticket: 'Заявка в поддержку',
                              package_request: 'Заявка на пакет',
                            } as Record<string, string>
                          )[item.resource_type] || item.resource_type}
                          <small>{item.resource_id || '—'}</small>
                        </td>
                        <td>
                          <button
                            className="text-link"
                            onClick={() => {
                              setDetail(undefined);
                              setSelected(item.id);
                            }}
                            aria-label={`Открыть событие ${item.id}`}
                          >
                            Открыть
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!loading && !error && !items.length && (
              <Empty title="Событий пока нет">
                <p className="text text--muted">Попробуйте изменить фильтры или период.</p>
              </Empty>
            )}
            {cursor && !error && (
              <Button variant="secondary" disabled={loading} onClick={() => void load(cursor)}>
                Показать ещё
              </Button>
            )}
          </Panel>
          {selected && (
            <Modal title="Событие журнала" onClose={() => setSelected('')}>
              {detailError ? (
                <>
                  <p role="alert">{detailError}</p>
                  <Button onClick={() => setDetailVersion((v) => v + 1)}>Повторить</Button>
                </>
              ) : !detail ? (
                <p role="status">Загружаем событие…</p>
              ) : (
                <dl className="audit__detail">
                  {[
                    ['Действие', auditActions[detail.action] || detail.action],
                    ['Код действия', detail.action],
                    ['Дата и время', date(detail.created_at)],
                    ['ID события', detail.id],
                    ['Компания', detail.account_id],
                    ['Участник', detail.actor_id],
                    ['Тип объекта', detail.resource_type],
                    ['ID объекта', detail.resource_id],
                    ['ID запроса', detail.request_id],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value || '—'}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </Modal>
          )}
        </>
      )}
    </div>
  );
}
