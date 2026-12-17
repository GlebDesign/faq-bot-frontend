import { useEffect, useRef, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { OperatorRequestLink } from '../components/OperatorRequestLink';
import { useSession } from '../auth/AuthProvider';
import { useRetry } from '../api/retry';
import { Button, Heading, Panel, Select } from '../ui';
import { cabinetError, operationKey } from '../api/cabinet';
import { packagesApi } from '../api/packages';
import type { Balance, Decision, Package, PackageRequest } from '../api/packages';

type BalanceContext = {
  balance: Balance | null;
  balanceError: string;
  refresh: () => void;
  canManage: boolean;
};
export const useBalance = () => useOutletContext<BalanceContext>();
const utcSortKey = (value: string) =>
  value.replace(/(?:\.(\d+))?Z$/, (_, fraction = '') => fraction.padEnd(9, '0'));
const number = (value: number) => value.toLocaleString('ru-RU');
const statuses: Record<PackageRequest['status'], string> = {
  pending: 'На рассмотрении',
  approved: 'Одобрена',
  rejected: 'Отклонена',
  cancelled: 'Отменена',
};
const reasons: Record<string, string> = {
  order_unconfirmed: 'Заказ не подтверждён',
  invalid_request: 'Недействительная заявка',
  duplicate_request: 'Дублирующая заявка',
};

function RequestStatus({ item }: { item: PackageRequest }) {
  return (
    <div>
      <strong>{statuses[item.status]}</strong> · {number(item.requests)} обращений
      {item.reason && <p>{reasons[item.reason] ?? item.reason}</p>}
      <p className="text text--small">
        UUID заявки <code>{item.id}</code>
      </p>
    </div>
  );
}

export function Tokens() {
  const { balance, balanceError, refresh, canManage } = useBalance();
  const { user } = useSession();
  const scope = JSON.stringify([user?.id, user?.accountId]);
  const [catalog, setCatalog] = useState<Package[]>();
  const [requests, setRequests] = useState<PackageRequest[]>();
  const [catalogError, setCatalogError] = useState('');
  const [requestsError, setRequestsError] = useState('');
  const [load, setLoad] = useState(0);
  const [busy, setBusy] = useState(false);
  const [mutationError, setMutationError] = useState('');
  const [submission, saveSubmission] = useRetry<{ id: string; key: string }>(
    `faq-package-submit:${scope}`,
  );

  useEffect(() => {
    const controller = new AbortController();
    setCatalogError('');
    setRequestsError('');
    void packagesApi
      .catalog(controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setCatalog(items);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setCatalog(undefined);
        setCatalogError(cabinetError(error));
      });
    if (canManage)
      void packagesApi
        .requests(controller.signal)
        .then((items) => {
          if (!controller.signal.aborted) setRequests(items);
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setRequests(undefined);
          setRequestsError(cabinetError(error));
        });
    return () => controller.abort();
  }, [load, canManage]);

  function reload() {
    setCatalog(undefined);
    setRequests(undefined);
    setLoad((value) => value + 1);
  }

  function update(item: PackageRequest) {
    setRequests((items) =>
      [item, ...(items ?? []).filter((entry) => entry.id !== item.id)].sort(
        (a, b) =>
          utcSortKey(b.created_at).localeCompare(utcSortKey(a.created_at)) ||
          b.id.localeCompare(a.id),
      ),
    );
  }

  async function refreshRequest(id: string) {
    refresh();
    try {
      update(await packagesApi.request(id));
    } catch (error) {
      setRequestsError(`Не удалось обновить статус. ${cabinetError(error)}`);
    }
  }

  async function submit(id: string) {
    const current = submission ?? { id, key: operationKey() };
    saveSubmission(current);
    setMutationError('');
    setRequestsError('');
    setBusy(true);
    try {
      const item = await packagesApi.create(current.id, current.key);
      update(item);
      saveSubmission(undefined, current.key);
      await refreshRequest(item.id);
    } catch (error) {
      setMutationError(cabinetError(error));
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    setMutationError('');
    setRequestsError('');
    setBusy(true);
    try {
      update(await packagesApi.cancel(id));
    } catch (error) {
      setMutationError(cabinetError(error));
    } finally {
      await refreshRequest(id);
      setBusy(false);
    }
  }

  return (
    <div className="account-page tokens">
      <Heading title="Обращения" sub="Общий баланс компании и заявки на пакеты" />
      {canManage && (
        <Panel>
          <h2>Баланс компании</h2>
          {balance ? (
            <>
              <p>
                Доступно обращений <strong>{number(balance.remaining_requests)}</strong>
              </p>
              <p>
                В резерве {number(balance.reserved_requests)} · Использовано{' '}
                {number(balance.usage.consumed_requests)}
              </p>
              <p>
                Действующие начисления {number(balance.allocations.active_count)} ·{' '}
                {number(balance.allocations.active_requests)} обращений
              </p>
              {balance.expires_at && (
                <p>Ближайшее истечение {new Date(balance.expires_at).toLocaleString('ru-RU')}</p>
              )}
            </>
          ) : balanceError ? (
            <p role="alert">{balanceError}</p>
          ) : (
            <p role="status">Загружаем баланс…</p>
          )}
          <Button variant="secondary" onClick={refresh}>
            Обновить баланс
          </Button>
        </Panel>
      )}
      <Panel>
        <h2>Доступные пакеты</h2>
        {catalogError ? (
          <p role="alert">{catalogError}</p>
        ) : !catalog ? (
          <p role="status">Загружаем каталог…</p>
        ) : (
          !catalog.length && <p>Каталог пока пуст.</p>
        )}
        <div className="tokens__options">
          {catalog?.map((item) => (
            <div className="token-package token-package--catalog" key={item.id}>
              <strong>{item.name}</strong>
              <p>{number(item.requests)} обращений</p>
              {canManage && (
                <Button
                  disabled={busy || !requests || !!submission}
                  onClick={() => void submit(item.id)}
                >
                  Подать заявку
                </Button>
              )}
            </div>
          ))}
        </div>
        {canManage && submission && (
          <>
            <Button disabled={busy || !requests} onClick={() => void submit(submission.id)}>
              Повторить подачу
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                saveSubmission(undefined, submission.key);
                reload();
              }}
            >
              Отказаться от повтора подачи
            </Button>
          </>
        )}
        {mutationError && <p role="alert">{mutationError}</p>}
      </Panel>
      {canManage && (
        <Panel>
          <h2>Заявки компании</h2>
          {requestsError ? (
            <p role="alert">{requestsError}</p>
          ) : !requests ? (
            <p role="status">Загружаем заявки…</p>
          ) : (
            !requests.length && <p>Заявок пока нет.</p>
          )}
          <ul>
            {requests?.map((item) => (
              <li key={item.id}>
                <RequestStatus item={item} />
                {item.status === 'pending' && <OperatorRequestLink id={item.id} kind="package" />}
                {item.status === 'pending' && (
                  <Button disabled={busy} variant="secondary" onClick={() => void cancel(item.id)}>
                    Отменить заявку
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <Button disabled={busy} variant="secondary" onClick={reload}>
            Обновить данные
          </Button>
        </Panel>
      )}
      <Link to="/app/platform/package-requests">Решение по заявке для оператора платформы</Link>
    </div>
  );
}

const uuidPattern = '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}';
const decisionOptions = [
  ['external_order', 'Подтвердить внешний заказ'],
  ['manual_grant', 'Выдать пакет вручную'],
  ['rejected', 'Отклонить заявку'],
] as const;

export function PackageOperator() {
  const { user } = useSession();
  const [params] = useSearchParams();
  const initialId = params.get('id') ?? '';
  return (
    <PackageDecision key={`${user?.id}:${user?.accountId}:${initialId}`} initialId={initialId} />
  );
}
function PackageDecision({ initialId }: { initialId: string }) {
  const { refresh } = useBalance();
  const [action, setAction] = useState('external_order');
  const { user } = useSession();
  const scope = JSON.stringify([user?.id, user?.accountId]);
  const [attempt, saveAttempt] = useRetry<{ id: string; decision: Decision; key: string }>(
    `faq-package-decision:${scope}`,
  );
  const [result, setResult] = useState<PackageRequest & { replayed: boolean }>();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');

  async function decide(current: NonNullable<typeof attempt>) {
    if (busyRef.current) return;
    busyRef.current = true;
    saveAttempt(current);
    setError('');
    setResult(undefined);
    setBusy(true);
    try {
      setResult(await packagesApi.decide(current.id, current.decision, current.key));
      refresh();
    } catch (failure) {
      setError(cabinetError(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="account-page package-operator">
      <Heading
        title="Решение по заявке"
        sub="Укажите UUID заявки и основание решения"
        action={
          <Link className="text-link" to="/app/platform/support">
            Обработка поддержки
          </Link>
        }
      />
      <Panel>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (attempt || busy) return;
            const data = new FormData(event.currentTarget);
            const field = (name: string) => String(data.get(name) ?? '');
            let decision: Decision;
            if (action === 'rejected') {
              decision = { status: 'rejected', reason: field('reason') };
            } else if (action === 'manual_grant') {
              decision = {
                status: 'approved',
                basis: {
                  kind: 'manual_grant',
                  service_code: field('service'),
                  reference_id: field('reference'),
                },
              };
            } else {
              decision = {
                status: 'approved',
                basis: { kind: 'external_order', order_id: field('order') },
              };
            }
            void decide({ id: field('id'), key: operationKey(), decision });
          }}
        >
          <fieldset className="package-operator__fields" disabled={!!attempt || busy}>
            <label className="field">
              UUID заявки{' '}
              <input
                required
                name="id"
                pattern={uuidPattern}
                defaultValue={attempt?.id ?? initialId}
              />
            </label>
            <label className="field">
              Действие
              <Select
                aria-label="Действие"
                value={action}
                onValueChange={setAction}
                disabled={!!attempt || busy}
              >
                {decisionOptions.map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </label>
            {action === 'external_order' && (
              <label className="field">
                Идентификатор внешнего заказа{' '}
                <input required name="order" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,79}" />
              </label>
            )}
            {action === 'manual_grant' && (
              <>
                <label className="field">
                  Код выдачи
                  <Select name="service" aria-label="Код выдачи" disabled={!!attempt || busy}>
                    <option value="demo">Демо</option>
                    <option value="support">Поддержка</option>
                    <option value="correction">Коррекция</option>
                  </Select>
                </label>
                <label className="field">
                  UUID внутренней записи <input required name="reference" pattern={uuidPattern} />
                </label>
              </>
            )}
            {action === 'rejected' && (
              <label className="field">
                Причина
                <Select name="reason" aria-label="Причина" disabled={!!attempt || busy}>
                  {Object.entries(reasons).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {!attempt && <Button>Сохранить решение</Button>}
          </fieldset>
        </form>
        {busy && <p role="status">Отправляем решение…</p>}
        {error && <p role="alert">{error}</p>}
        {result && (
          <div role="status">
            <RequestStatus item={result} />
            <p>{result.replayed ? 'Получено ранее сохранённое решение' : 'Решение сохранено'}</p>
          </div>
        )}
        {attempt && (
          <>
            <p>
              UUID заявки <code>{attempt.id}</code>
            </p>
            <Button disabled={busy} onClick={() => void decide(attempt)}>
              Повторить запрос решения
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                saveAttempt(undefined, attempt.key);
                setError('');
                setResult(undefined);
              }}
            >
              Заполнить новое решение
            </Button>
          </>
        )}
      </Panel>
    </div>
  );
}
