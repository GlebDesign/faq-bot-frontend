import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api';
import { supportApi, supportStatuses, supportCategories } from '../api/support';
import type { SupportTicket } from '../api/support';
import { cabinetError, operationKey } from '../api/cabinet';
import { useRetry } from '../api/retry';
import { useSession } from '../auth/AuthProvider';
import { Button, Field, Heading, Panel, Select } from '../ui';
type Target = 'in_progress' | 'resolved' | 'closed';
export function SupportOperator() {
  const { user } = useSession();
  const [params] = useSearchParams();
  const initialId = params.get('id') ?? '';
  return <Operator key={`${user?.id}:${user?.accountId}:${initialId}`} initialId={initialId} />;
}
function Operator({ initialId }: { initialId: string }) {
  const { user } = useSession();
  const [pending, setPending] = useRetry<{ key: string; id: string; status: Target }>(
    `faq-support-operator:${user?.accountId}:${user?.id}`,
  );
  const [id, setId] = useState(pending?.id ?? initialId);
  const [status, setStatus] = useState<Target>(pending?.status ?? 'in_progress');
  const [result, setResult] = useState<SupportTicket>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <div className="account-page support-operator">
      <Heading
        title="Обработка заявки поддержки"
        sub="Изменение статуса по номеру заявки для операторов платформы"
      />
      <Panel>
        <form
          className="support-operator__form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busyRef.current) return;
            const action = pending ?? { key: operationKey(), id: id.trim(), status };
            setPending(action);
            busyRef.current = true;
            setBusy(true);
            setError('');
            setResult(undefined);
            try {
              const value = await supportApi.changeStatus(action.id, action.status, action.key);
              if (!mounted.current) return;
              setResult(value);
              setPending(undefined, action.key);
            } catch (failure) {
              if (mounted.current) {
                if (
                  failure instanceof ApiError &&
                  [400, 401, 403, 404, 409].includes(failure.status)
                )
                  setPending(undefined, action.key);
                setError(
                  failure instanceof ApiError && failure.status === 403
                    ? 'Для изменения статуса нужны права оператора поддержки.'
                    : cabinetError(failure),
                );
              }
            } finally {
              busyRef.current = false;
              if (mounted.current) setBusy(false);
            }
          }}
        >
          <Field
            label="ID заявки поддержки"
            required
            pattern="[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
            value={id}
            disabled={busy || !!pending}
            onChange={(event) => setId(event.target.value)}
          />
          <label className="field">
            <span>Новый статус</span>
            <Select
              aria-label="Новый статус поддержки"
              value={status}
              disabled={busy || !!pending}
              onValueChange={(value) => setStatus(value as Target)}
            >
              {(['in_progress', 'resolved', 'closed'] as const).map((value) => (
                <option key={value} value={value}>
                  {supportStatuses[value]}
                </option>
              ))}
            </Select>
          </label>
          {error && (
            <p role="alert" className="text text--error">
              {error}
            </p>
          )}
          <Button disabled={busy}>
            {busy ? 'Обновляем…' : pending ? 'Повторить изменение статуса' : 'Изменить статус'}
          </Button>
        </form>
      </Panel>
      {result && (
        <Panel>
          <h2>Результат операции</h2>
          <dl className="support-operator__result">
            <div>
              <dt>Заявка</dt>
              <dd>{result.id}</dd>
            </div>
            <div>
              <dt>Статус</dt>
              <dd>{supportStatuses[result.status]}</dd>
            </div>
            <div>
              <dt>Категория</dt>
              <dd>{supportCategories[result.category]}</dd>
            </div>
            <div>
              <dt>Описание</dt>
              <dd className="text--pre-wrap">{result.description}</dd>
            </div>
          </dl>
          <h3>История статусов</h3>
          <ol>
            {result.history.map((item, index) => (
              <li key={index}>
                {new Date(item.changed_at).toLocaleString('ru-RU')} · {supportStatuses[item.status]}
              </li>
            ))}
          </ol>
        </Panel>
      )}
      <Link className="text-link" to="/app/platform/package-requests">
        Решения по пакетам обращений
      </Link>
    </div>
  );
}
