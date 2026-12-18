import { isLiveCabinet } from '../features';
import { UnavailableFeature } from '../components/UnavailableFeature';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Send } from 'lucide-react';
import { useStore } from '../store';
import { Badge, Button, Heading, Modal, Panel, Progress, Select } from '../ui';
import { useSession } from '../auth/AuthProvider';
import { ApiError } from '../api';
import { cabinetError, operationKey } from '../api/cabinet';
import { useRetry } from '../api/retry';
import { chatApi } from '../api/chat';
import type { ChatMessage, ChatReply, ChatStatus, Conversation } from '../api/chat';
import { useBalance } from './Tokens';
import { usePendingRefresh } from '../hooks/usePendingRefresh';
export function demoAnswer(question: string) {
  const q = question.toLowerCase();
  if (/возврат|вернуть/.test(q))
    return {
      text: 'Товар можно вернуть в течение 14 дней после получения. Для возврата заполните форму на сайте и укажите номер заказа.',
      source: 'faq-acme.pdf · стр. 4',
    };
  if (/достав/.test(q))
    return {
      text: 'Доставка по России занимает от 3 до 7 рабочих дней. Для заказов от 5000 рублей доставка бесплатна.',
      source: 'Условия доставки',
    };
  return {
    text: 'В базе знаний нет подходящей информации. Добавьте материал по этому вопросу или оставьте заявку специалисту.',
  };
}
const chatStatuses: Record<ChatStatus, string> = {
  accepted: 'Запрос принят. Ожидаем ответ…',
  generating: 'Агент готовит ответ…',
  completed: 'Ответ получен',
  no_answer: 'Ответ не найден',
  failed: 'Ответ недоступен',
  cancelled: 'Запрос отменён',
};

export function Testing() {
  const { id } = useParams();
  const { user } = useSession();
  if (!id) return null;
  const scope = JSON.stringify([user?.id, user?.accountId, id]);
  return <TestChat key={scope} agent={id} scope={scope} />;
}

function TestChat({ agent, scope }: { agent: string; scope: string }) {
  const { db } = useStore();
  const canSend =
    !isLiveCabinet || db.projects.find((item) => item.id === agent)?.status === 'published';
  const { refresh } = useBalance();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selection, setSelection] = useState('');
  const [listError, setListError] = useState('');
  const [listAttempt, setListAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [creation, saveCreation] = useRetry<{ key: string }>(`faq-create-dialog:${scope}`);
  const [createError, setCreateError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setListError('');
    void chatApi
      .conversations(agent, controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setConversations(items);
        setSelection((previous) =>
          items.some((item) => item.id === previous) ? previous : (items[0]?.id ?? ''),
        );
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setConversations([]);
        setSelection('');
        setListError(cabinetError(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [agent, listAttempt]);

  async function create() {
    if (!canSend) return;
    const key = creation?.key ?? operationKey();
    saveCreation({ key });
    setCreateError('');
    setCreating(true);
    try {
      const item = await chatApi.create(agent, key);
      setConversations((items) => [item, ...items.filter((other) => other.id !== item.id)]);
      setSelection(item.id);
      saveCreation(undefined, key);
    } catch (error) {
      setCreateError(cabinetError(error));
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <Heading
        title="Проверка ответов"
        sub="Диалоги тестового чата"
        action={
          !isLiveCabinet ? (
            <Link className="button button--secondary" to={`/app/projects/${agent}/auto-check`}>
              Автоматическая проверка
            </Link>
          ) : undefined
        }
      />
      <Panel className="testing__chat">
        <div className="layout-row layout-row--between">
          <h3>Тестовый чат</h3>
          <Button
            type="button"
            disabled={loading || creating || !!listError || !canSend}
            onClick={() => void create()}
          >
            {creation && !creating ? 'Повторить создание' : 'Новый диалог'}
          </Button>
        </div>
        {!canSend && (
          <p role="status">
            Отправка вопросов недоступна: бот ещё не опубликован. Нажмите «Опубликовать бота» выше.
          </p>
        )}
        {loading && <p role="status">Загружаем диалоги…</p>}
        {listError && (
          <>
            <p role="alert">{listError}</p>
            <Button onClick={() => setListAttempt((value) => value + 1)}>Повторить загрузку</Button>
          </>
        )}
        {createError && <p role="alert">{createError}</p>}
        {creation && !creating && (
          <Button
            variant="secondary"
            onClick={() => {
              saveCreation(undefined, creation.key);
              setCreateError('');
            }}
          >
            Отказаться от повтора создания
          </Button>
        )}
        {!loading &&
          !listError &&
          (conversations.length ? (
            <>
              <label className="field">
                <span>Диалог</span>
                <Select aria-label="Диалог" value={selection} onValueChange={setSelection}>
                  {conversations.map((item) => (
                    <option key={item.id} value={item.id}>
                      {new Date(item.created_at).toLocaleString('ru-RU')} · {item.id.slice(0, 8)}
                    </option>
                  ))}
                </Select>
              </label>
              {selection && (
                <ChatHistory
                  key={selection}
                  agent={agent}
                  id={selection}
                  storageKey={`faq-chat-retry:${scope}:${selection}`}
                  onResult={refresh}
                  canSend={canSend}
                />
              )}
            </>
          ) : (
            <p>Создайте диалог, чтобы задать вопрос.</p>
          ))}
      </Panel>
    </>
  );
}

type SendAttempt = { text: string; key: string; messageID?: string };

function ChatHistory({
  agent,
  id,
  storageKey,
  onResult,
  canSend,
}: {
  agent: string;
  id: string;
  storageKey: string;
  onResult: () => void;
  canSend: boolean;
}) {
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [version, setVersion] = useState(0);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [attempt, saveAttempt] = useRetry<SendAttempt>(storageKey);
  const [response, setResponse] = useState<{ text: string; reply: ChatReply }>();
  const reply = response?.reply;
  const last = useRef<HTMLDivElement>(null);
  const [sendError, setSendError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setHistoryError('');
    void chatApi
      .history(id, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setHistory(items.reverse());
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setHistory([]);
        setResponse(undefined);
        setHistoryError(cabinetError(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, version]);

  const saved = history.find((item) => item.id === (reply?.message_id ?? attempt?.messageID));
  const settled = saved && saved.status !== 'accepted' && saved.status !== 'generating';
  usePendingRefresh(
    history.some((item) => item.status === 'accepted' || item.status === 'generating') ||
      (!!attempt?.messageID && !settled),
    loading || !!historyError || sending,
    () => setVersion((value) => value + 1),
    id,
  );

  useEffect(() => {
    if (!settled || !attempt || saved.id !== attempt.messageID) return;
    saveAttempt(undefined, attempt.key);
    setSendError('');
    onResult();
  }, [settled, saved, attempt, saveAttempt, onResult]);

  useEffect(() => {
    last.current?.scrollIntoView({ block: 'nearest' });
  }, [history, reply]);

  async function send() {
    if (!canSend) return;
    const current = attempt ?? { text: message, key: operationKey() };
    if (!current.text.trim() || [...current.text].length > 4000 || sendingRef.current) return;
    sendingRef.current = true;
    saveAttempt(current);
    setSendError('');
    setSending(true);
    try {
      const result = await chatApi.send(agent, id, current.text, current.key);
      setResponse({ text: current.text, reply: result });
      setMessage('');
      if ('operation_id' in result) {
        saveAttempt({ ...current, messageID: result.message_id }, current.key);
      } else {
        saveAttempt(undefined, current.key);
        onResult();
      }
      setVersion((value) => value + 1);
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        setHistory([]);
        setResponse(undefined);
        setHistoryError(cabinetError(error));
      } else {
        if (
          error instanceof ApiError &&
          ([400, 409].includes(error.status) ||
            error.code === 'ai_unavailable' ||
            error.code === 'deadline_exceeded')
        ) {
          saveAttempt(undefined, current.key);
          setResponse(undefined);
          setVersion((value) => value + 1);
        }
        setSendError(cabinetError(error));
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  const pending = !!attempt?.messageID;
  const overlay = reply && (!saved || (!settled && 'answer' in reply));
  const rows = history.filter((entry) => !overlay || entry.id !== reply?.message_id);
  const latest = overlay &&
    reply && {
      question: response.text,
      answer: 'answer' in reply ? reply.answer : null,
      status: reply.status,
    };
  return (
    <>
      {loading && <p role="status">Загружаем историю…</p>}
      {historyError ? (
        <>
          <p role="alert">{historyError}</p>
          <Button onClick={() => setVersion((value) => value + 1)}>Повторить загрузку</Button>
        </>
      ) : (
        <>
          <div className="conversation conversation--test" aria-live="polite">
            {!loading && !history.length && !reply && <p>В этом диалоге ещё нет сообщений.</p>}
            {rows.map((entry) => (
              <ChatEntry
                key={entry.id}
                question={entry.question}
                status={entry.status}
                answer={entry.answer}
              />
            ))}
            {latest && <ChatEntry {...latest} />}
            {reply && 'sources' in reply && reply.sources.length > 0 && (
              <section aria-label="Источники ответа">
                <h3>Источники ответа</h3>
                {reply.sources.map((source) => (
                  <details key={source.citation_id}>
                    <summary>
                      {source.display_name} · {source.locator}
                    </summary>
                    <blockquote>{source.excerpt}</blockquote>
                  </details>
                ))}
              </section>
            )}
            <div ref={last} />
          </div>
          {sendError && <p role="alert">{sendError}</p>}
          {attempt ? (
            <Button
              disabled={sending || loading || (!pending && !canSend)}
              onClick={() => (pending ? setVersion((value) => value + 1) : void send())}
            >
              {sending ? 'Отправляем…' : pending ? 'Проверить ответ' : 'Повторить отправку'}
            </Button>
          ) : (
            <form
              className="composer"
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <input
                aria-label="Тестовый вопрос"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="Задайте вопрос агенту…"
                required
                autoComplete="off"
                disabled={!canSend}
              />
              <Button
                variant="dark"
                aria-label="Отправить"
                disabled={
                  !canSend || loading || sending || !message.trim() || [...message].length > 4000
                }
              >
                <Send size={16} aria-hidden="true" /> <span>Отправить</span>
              </Button>
            </form>
          )}
          {!attempt && [...message].length > 4000 && (
            <p role="alert">Вопрос должен содержать не более 4000 символов.</p>
          )}
          {attempt && (
            <Button
              variant="secondary"
              disabled={sending || loading}
              onClick={() => {
                saveAttempt(undefined, attempt.key);
                setResponse(undefined);
                setMessage('');
                setSendError('');
              }}
            >
              Прекратить повтор и задать другой вопрос
            </Button>
          )}
          {!attempt &&
            history.some((entry) => ['accepted', 'generating'].includes(entry.status)) && (
              <Button disabled={loading} onClick={() => setVersion((value) => value + 1)}>
                Обновить историю
              </Button>
            )}
        </>
      )}
    </>
  );
}

function ChatEntry({
  question,
  status,
  answer,
}: {
  question?: string;
  status: ChatStatus;
  answer: string | null;
}) {
  return (
    <>
      {question && (
        <div className="bubble bubble--user">
          <p>{question}</p>
        </div>
      )}
      {answer ? (
        <div className="bubble bubble--bot">
          {status === 'no_answer' && <strong>{chatStatuses.no_answer}</strong>}
          <p>{answer}</p>
        </div>
      ) : (
        <p>{chatStatuses[status]}</p>
      )}
    </>
  );
}

const questions = [
  'Сколько стоит доставка?',
  'Какие сроки доставки?',
  'Как оформить возврат?',
  'Какие способы оплаты?',
  'Где находится мой заказ?',
  'Есть ли гарантия на товар?',
  'Как изменить состав заказа?',
  'Можно ли отменить заказ?',
  'Доставляете ли вы в регионы?',
  'Как связаться с поддержкой?',
];
const scores = [9, 9, 10, 8, 7, 9, 8, 9, 6, 9];
export function AutoCheck() {
  return isLiveCabinet ? (
    <UnavailableFeature
      title="Автоматическая проверка"
      message="Автоматическая проверка пока недоступна. Используйте тестовый чат в проекте."
    />
  ) : (
    <LocalAutoCheck />
  );
}
function LocalAutoCheck() {
  const { id } = useParams();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [selected, setSelected] = useState<number>();
  const [niche, setNiche] = useState('Интернет-магазин');
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(
      () =>
        setProgress((p) => {
          if (p >= 90) {
            setRunning(false);
            return 100;
          }
          return p + 10;
        }),
      260,
    );
    return () => clearInterval(timer);
  }, [running]);
  const complete = progress === 100;
  return (
    <>
      <Heading
        title="Автоматическая проверка"
        sub="Определите нишу и проверьте ответы на 10 типовых вопросов"
      />
      <div className="testing__grid">
        <Panel>
          <div className="layout-row layout-row--between">
            <div>
              <h3>Автопроверка</h3>
              <p className="text text--small text--muted">10 вопросов по нише проекта</p>
            </div>
            <Link
              className="button button--secondary button--compact"
              to={`/app/projects/${id}/test`}
            >
              Ручная проверка
            </Link>
          </div>
          <label className="field">
            <span>Ниша проекта</span>
            <Select
              disabled={running}
              value={niche}
              onValueChange={(value) => {
                setNiche(value);
                setProgress(0);
              }}
            >
              <option>Интернет-магазин</option>
              <option>Услуги</option>
              <option>Образование</option>
            </Select>
          </label>
          {running && (
            <>
              <Progress value={progress} />
              <p className="text text--muted text--small">
                Проверено {progress / 10} из 10 вопросов
              </p>
            </>
          )}
          {questions.map((q, i) => (
            <button key={q} className="auto-result" onClick={() => setSelected(i)}>
              <span className="number">{i + 1}</span>
              <span>
                {niche === 'Интернет-магазин'
                  ? q
                  : [
                      'Как записаться?',
                      'Сколько стоят услуги?',
                      'Как отменить запись?',
                      'Как оплатить?',
                      'Какие сроки?',
                      'Есть ли гарантия?',
                      'Как изменить заявку?',
                      'Есть ли возврат?',
                      'Работаете ли вы онлайн?',
                      'Как связаться с поддержкой?',
                    ][i]}
              </span>
              {complete && (
                <>
                  <b className={scores[i] < 8 ? 'text text--accent' : 'text text--positive'}>
                    {scores[i]} / 10
                  </b>
                  <Badge good={scores[i] >= 8}>{scores[i] < 8 ? 'Проверить' : 'Хорошо'}</Badge>
                </>
              )}
            </button>
          ))}
        </Panel>
        <Panel>
          <h3>Результат проверки</h3>
          {complete ? (
            <>
              <h2 className="text text--hero-number">8,4 / 10</h2>
              <p className="text text--positive">Высокое качество ответов</p>
              <div className="layout-grid layout-grid--two metrics-summary">
                <div>
                  <b>8</b>
                  <span>хороших ответов</span>
                </div>
                <div>
                  <b className="text text--accent">2</b>
                  <span>нужно проверить</span>
                </div>
              </div>
              <Button
                variant="secondary"
                className="button--full"
                onClick={() => {
                  setProgress(0);
                  setRunning(true);
                }}
              >
                Повторить проверку
              </Button>
              <Link
                className="button button--primary button--full"
                to={`/app/projects/${id}/widget`}
              >
                Перейти к виджету
              </Link>
              <Link
                className="button button--secondary button--full"
                to={`/app/projects/${id}/materials`}
              >
                Изменить материалы
              </Link>
            </>
          ) : (
            <>
              <p className="text text--muted">
                Система сгенерирует 10 типовых вопросов и оценит ответы агента.
              </p>
              <Button
                className="button--full"
                disabled={running}
                onClick={() => {
                  setProgress(0);
                  setRunning(true);
                }}
              >
                {running ? 'Проверка…' : 'Запустить проверку'}
              </Button>
            </>
          )}
        </Panel>
      </div>
      {selected !== undefined && (
        <Modal title={questions[selected]} onClose={() => setSelected(undefined)}>
          <h3>Ответ агента</h3>
          <p>{demoAnswer(questions[selected]).text}</p>
          <p className="text text--small text--muted">
            {complete
              ? `Оценка: ${scores[selected]} / 10. Соответствие вопросу, полнота ответа, наличие источника.`
              : 'Запустите проверку, чтобы увидеть оценку.'}
          </p>
        </Modal>
      )}
    </>
  );
}
