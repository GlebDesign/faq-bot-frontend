import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useParams } from 'react-router-dom';
import { MessageSquare, Send, X } from 'lucide-react';
import { ApiError } from '../api';
import { visitorApi, visitorError, validVisitorSession } from '../api/visitor';
import type { VisitorSession, ContactInput } from '../api/visitor';
import type { ChatMessage } from '../api/chat';
import { validContactEmail } from '../api/contacts';
import { widgetFromSettings } from '../api/widget';
import { operationKey } from '../api/cabinet';
import { useRetry } from '../api/retry';
import { WidgetLauncher } from '../components/WidgetLauncher';
import { Button, Field } from '../ui';
import { isDemoAuth } from '../auth/AuthProvider';
import { WidgetDemo } from './Widget';
import { usePendingRefresh } from '../hooks/usePendingRefresh';

function parentOrigin() {
  const value = new URLSearchParams(location.search).get('parentOrigin');
  try {
    return value && new URL(value).origin === value ? value : null;
  } catch {
    return null;
  }
}
function notify(type: string, agent: string, config?: VisitorSession['widget_config']) {
  const origin = parentOrigin();
  if (origin && window.parent !== window)
    window.parent.postMessage({ type, agent, ...(config ? { config } : {}) }, origin);
}
export function VisitorWidget() {
  const { id } = useParams();
  if (isDemoAuth) return <WidgetDemo />;
  return <VisitorApp key={`${id}:${parentOrigin()}`} publicId={id!} />;
}
function VisitorApp({ publicId }: { publicId: string }) {
  const cacheKey = `faq-visitor-session:${publicId}:${parentOrigin() || 'standalone'}`;
  const [session, setSession] = useState<VisitorSession | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const embedded = new URLSearchParams(location.search).has('embed');
  const [open, setOpen] = useState(embedded);
  useEffect(() => {
    if (!embedded) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') notify('faq:close', publicId);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [embedded, publicId]);
  function clearSession(value: VisitorSession | null) {
    try {
      sessionStorage.removeItem(cacheKey);
      if (value)
        for (const key of Object.keys(sessionStorage))
          if (
            key.startsWith(`faq-visitor-contact:${value.conversation_id}:`) ||
            key.startsWith(`faq-visitor-receipt:${value.conversation_id}:`) ||
            key === `faq-visitor-message:${value.conversation_id}`
          )
            sessionStorage.removeItem(key);
    } catch {
      /* Storage is optional. */
    }
  }
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setSession(null);
    let saved: VisitorSession | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(cacheKey) || 'null');
    } catch {
      /* Create a session below. */
    }
    if (saved && validVisitorSession(saved)) {
      setSession(saved);
      setLoading(false);
      return;
    }
    clearSession(saved);
    visitorApi
      .create(publicId)
      .then((value) => {
        if (!active) return;
        setSession(value);
        try {
          sessionStorage.setItem(cacheKey, JSON.stringify(value));
        } catch {
          /* The session remains available in memory. */
        }
      })
      .catch((failure) => {
        if (active) setError(visitorError(failure));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [cacheKey, publicId, version]);
  useEffect(() => {
    if (!session) return;
    notify('faq:ready', publicId, session.widget_config);
    const timer = setTimeout(
      () => {
        clearSession(session);
        setSession(null);
        setError('Сессия чата истекла. Начните новый диалог.');
      },
      Math.min(2147483647, Math.max(1, Date.parse(session.expires_at) - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [session, publicId]);
  function restart() {
    clearSession(session);
    setVersion((v) => v + 1);
  }
  const config = session
    ? widgetFromSettings({
        draft: session.widget_config,
        config_revision: session.config_revision,
        published_config_revision: session.config_revision,
      })
    : null;
  return (
    <div className={`widget-demo ${embedded ? 'widget-demo--embedded' : ''}`}>
      {!embedded && (
        <>
          <div className="text text--eyebrow">FAQ BOT</div>
          <h1>Помощник компании</h1>
          <p className="text text--muted">Задайте вопрос боту или оставьте заявку на связь.</p>
        </>
      )}
      {embedded && (loading || error || !session) && (
        <button
          className="visitor-chat__dismiss icon-button"
          aria-label="Закрыть виджет"
          onClick={() => notify('faq:close', publicId)}
        >
          <X size={18} />
        </button>
      )}
      {loading ? (
        <p role="status">Открываем чат…</p>
      ) : error || !session || !config ? (
        <div className="visitor-chat__error">
          <p role="alert">{error || 'Чат недоступен.'}</p>
          <Button onClick={restart}>Начать новый диалог</Button>
        </div>
      ) : open ? (
        <div
          className="widget-demo__window"
          style={{
            [config.position === 'right' ? 'right' : 'left']: embedded ? 0 : config.offset,
            bottom: embedded ? 0 : (config.offsetY ?? config.offset),
            maxWidth: embedded ? '100%' : `calc(100vw - ${2 * config.offset}px)`,
          }}
        >
          <button
            className="widget-demo__close"
            aria-label="Закрыть виджет"
            onClick={() => {
              if (embedded) notify('faq:close', publicId);
              else setOpen(false);
            }}
          >
            <X size={18} />
          </button>
          <VisitorChat key={session.conversation_id} session={session} restart={restart} />
        </div>
      ) : (
        <WidgetLauncher config={config} floating onClick={() => setOpen(true)} />
      )}
    </div>
  );
}
function VisitorChat({ session, restart }: { session: VisitorSession; restart: () => void }) {
  const c = session.widget_config;
  const [items, setItems] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [contact, setContact] = useState('');
  const [blocked, setBlocked] = useState(false);
  const mounted = useRef(true);
  const [pending, setPending] = useRetry<{ key: string; message: string }>(
    `faq-visitor-message:${session.conversation_id}`,
  );
  const [draft, setDraft] = useState(pending?.message ?? '');
  const end = useRef<HTMLDivElement>(null);
  usePendingRefresh(
    items.some((item) => item.status === 'accepted' || item.status === 'generating'),
    loading || busy || blocked || !!error,
    () => setVersion((value) => value + 1),
    session.conversation_id,
  );
  useEffect(() => {
    mounted.current = true;
    const request = new AbortController();
    setLoading(true);
    setError('');
    visitorApi
      .history(session, request.signal)
      .then((value) => {
        if (!request.signal.aborted) setItems(value);
      })
      .catch((failure) => {
        if (!request.signal.aborted) {
          if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) {
            setItems([]);
            setBlocked(true);
          }
          setError(visitorError(failure));
        }
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => {
      mounted.current = false;
      request.abort();
    };
  }, [session, version]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [items, contact]);
  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current) return;
    const form = event.currentTarget;
    const action = pending ?? {
      key: operationKey(),
      message: String(new FormData(form).get('message') || ''),
    };
    if (!action.message.trim() || [...action.message].length > 4000) {
      setError('Введите вопрос до 4000 символов.');
      return;
    }
    setPending(action);
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await visitorApi.send(session, action.message, action.key);
      const value = await visitorApi.history(session);
      if (!mounted.current) return;
      setItems(value);
      setPending(undefined, action.key);
      setDraft('');
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof ApiError && [400, 409, 422].includes(failure.status))
          setPending(undefined, action.key);
        if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) {
          setItems([]);
          setBlocked(true);
        }
        setError(visitorError(failure));
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const style = {
    '--widget-accent': c.primary_color,
    '--widget-bg': c.background_color,
    '--widget-message': c.message_color,
    '--widget-text': c.text_color,
    '--widget-radius': `${c.radius}px`,
    '--widget-font-size': `${c.font_size}px`,
    fontFamily: c.font_family === 'system' ? 'system-ui, sans-serif' : c.font_family,
  } as CSSProperties;
  return (
    <div className="widget visitor-chat" style={style}>
      <header className="widget__header">
        <MessageSquare size={20} />
        <span>{c.name}</span>
      </header>
      <div className="widget__messages" aria-live="polite">
        <div className="widget__bubble">{c.greeting}</div>
        {loading && <p role="status">Загружаем сообщения…</p>}
        {items.map((item) => (
          <div className="visitor-chat__exchange" key={item.id}>
            <div className="widget__bubble widget__bubble--visitor">{item.question}</div>
            <div className="widget__bubble">
              {item.answer ||
                {
                  accepted: 'Вопрос принят. Ожидаем ответ…',
                  generating: 'Готовим ответ…',
                  completed: 'Ответ недоступен.',
                  no_answer: 'В базе знаний нет информации по этому вопросу.',
                  failed: 'Не удалось получить ответ.',
                  cancelled: 'Запрос отменён.',
                }[item.status]}
            </div>
            {item.status === 'no_answer' &&
              (contact === item.id ? (
                <VisitorContact
                  key={item.id}
                  session={session}
                  message={item.id}
                  onCancel={() => setContact('')}
                  restart={restart}
                />
              ) : (
                <button
                  className="text-link visitor-chat__contact-link"
                  onClick={() => setContact(item.id)}
                >
                  Связаться со специалистом
                </button>
              ))}
          </div>
        ))}
        {error && (
          <div role="alert">
            <p>{error}</p>
            {blocked ? (
              <Button onClick={restart}>Начать новый диалог</Button>
            ) : (
              <button className="text-link" onClick={() => setVersion((v) => v + 1)}>
                Обновить диалог
              </button>
            )}
          </div>
        )}
        {!blocked &&
          items.some((item) => item.status === 'accepted' || item.status === 'generating') && (
            <button className="text-link" onClick={() => setVersion((v) => v + 1)}>
              Обновить ответы
            </button>
          )}
        <div ref={end} />
      </div>
      <form className="widget__composer" onSubmit={(event) => void send(event)}>
        <input
          name="message"
          aria-label="Сообщение в виджете"
          placeholder={c.placeholder}
          required
          maxLength={4000}
          disabled={busy || !!pending || blocked || loading}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="submit"
          disabled={busy || blocked || loading}
          aria-label={pending ? 'Повторить отправку сообщения' : 'Отправить сообщение'}
        >
          <Send size={17} />
        </button>
      </form>
    </div>
  );
}
function VisitorContact({
  session,
  message,
  onCancel,
  restart,
}: {
  session: VisitorSession;
  message: string;
  onCancel: () => void;
  restart: () => void;
}) {
  const receiptKey = `faq-visitor-receipt:${session.conversation_id}:${message}`;
  const [sent, setSent] = useState(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(receiptKey) || 'null');
      return value?.status === 'received' && typeof value.request_id === 'string';
    } catch {
      return false;
    }
  });
  const [pending, setPending] = useRetry<{ key: string; input: ContactInput }>(
    `faq-visitor-contact:${session.conversation_id}:${message}`,
  );
  const [email, setEmail] = useState(pending?.input.contact ?? '');
  const [consent, setConsent] = useState(!!pending);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [invalidConsent, setInvalidConsent] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (sent)
    return (
      <p className="visitor-chat__receipt" role="status">
        Заявка принята. Компания свяжется с вами по почте.
      </p>
    );
  return (
    <form
      className="visitor-chat__contact"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busyRef.current) return;
        if (!validContactEmail(email) || !consent) {
          setError('Укажите корректную почту и подтвердите согласие.');
          return;
        }
        const action = pending ?? {
          key: operationKey(),
          input: {
            message_id: message,
            contact: email,
            consent: true as const,
            consent_version: session.consent_version,
          },
        };
        setPending(action);
        busyRef.current = true;
        setBusy(true);
        setError('');
        try {
          const receipt = await visitorApi.contact(session, action.input, action.key);
          setPending(undefined, action.key);
          try {
            sessionStorage.setItem(receiptKey, JSON.stringify(receipt));
          } catch {
            /* Receipt stays in memory. */
          }
          if (mounted.current) {
            setEmail('');
            setSent(true);
          }
        } catch (failure) {
          if (mounted.current) {
            if (
              failure instanceof ApiError &&
              [400, 401, 403, 404, 409, 422].includes(failure.status)
            ) {
              setPending(undefined, action.key);
              setConsent(false);
            }
            if (failure instanceof ApiError && [401, 403, 404, 422].includes(failure.status))
              setInvalidConsent(true);
            setError(visitorError(failure));
          }
        } finally {
          busyRef.current = false;
          if (mounted.current) setBusy(false);
        }
      }}
    >
      <h3>Оставить заявку на связь</h3>
      <Field
        label="Почта для связи"
        type="email"
        autoComplete="email"
        required
        maxLength={254}
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        disabled={busy || !!pending || invalidConsent}
      />
      <label className="visitor-chat__consent">
        <input
          type="checkbox"
          required
          checked={consent}
          disabled={busy || !!pending || invalidConsent}
          onChange={(event) => setConsent(event.target.checked)}
        />
        <span>{session.consent_text}</span>
      </label>
      {error && <p role="alert">{error}</p>}
      {invalidConsent ? (
        <Button type="button" onClick={restart}>
          Начать новый диалог
        </Button>
      ) : (
        <Button disabled={busy || !consent}>
          {busy ? 'Отправляем…' : pending ? 'Повторить отправку заявки' : 'Оставить заявку'}
        </Button>
      )}
      <button className="text-link" type="button" disabled={busy} onClick={onCancel}>
        Вернуться к чату
      </button>
    </form>
  );
}
